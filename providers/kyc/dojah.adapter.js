import { KYC_ID_TYPES, KYC_STATUSES } from '../../config/constants.js';
import { ApiError } from '../../utils/ApiError.js';
import { logger as defaultLogger } from '../../utils/logger.js';

export function mapDojahStatus(rawStatus) {
  const normalized = String(rawStatus || '').trim().toLowerCase();
  if (['verified', 'exact_match', 'approved', 'success', 'completed', 'complete'].includes(normalized)) {
    return KYC_STATUSES.APPROVED;
  }
  if (['pending', 'pending_review'].includes(normalized)) {
    return KYC_STATUSES.PENDING_REVIEW;
  }
  if (['ongoing', 'in_progress', 'processing'].includes(normalized)) {
    return KYC_STATUSES.IN_PROGRESS;
  }
  if (['action_required', 'retry', 'abandoned'].includes(normalized)) {
    return KYC_STATUSES.ACTION_REQUIRED;
  }
  if (['failed', 'rejected', 'declined', 'mismatch', 'not_found'].includes(normalized)) {
    return KYC_STATUSES.REJECTED;
  }
  return KYC_STATUSES.PENDING_REVIEW;
}

function stripDataUrlPrefix(image) {
  const raw = String(image || '').trim();
  const match = raw.match(/^data:[^;]+;base64,(.*)$/i);
  return match ? match[1] : raw;
}

function getIdentityPath(idType) {
  return idType === KYC_ID_TYPES.BVN ? '/api/v1/kyc/bvn/full' : '/api/v1/kyc/nin';
}

function getSelfiePath(idType) {
  return idType === KYC_ID_TYPES.BVN ? '/api/v1/kyc/bvn/verify' : '/api/v1/kyc/nin/verify';
}

function getIdentifierField(idType) {
  return idType === KYC_ID_TYPES.BVN ? 'bvn' : 'nin';
}

/**
 * Responsibility: Adapt VerificationProvider calls to Dojah's synchronous Nigerian KYC APIs.
 * Inputs: DOJAH_APP_ID, DOJAH_SECRET_KEY, DOJAH_BASE_URL and optional fetch/logger test overrides.
 * Outputs: Normalized identity and selfie/liveness decisions.
 * Dependencies: config/constants.js, utils/ApiError.js, utils/crypto.js.
 */
export function createDojahAdapter(env, fetchFn = fetch, { logger = defaultLogger } = {}) {
  const baseUrl = env.DOJAH_BASE_URL.replace(/\/$/, '');

  function logProviderFailure({ operation, path, status = null, errorCode = null }) {
    logger.warn(
      { provider: 'DOJAH', operation, path, httpStatus: status, errorCode },
      'Dojah verification request failed'
    );
  }

  async function request(method, path, body, operation) {
    const safePath = path.split('?')[0];
    let response;
    try {
      response = await fetchFn(`${baseUrl}${path}`, {
        method,
        headers: {
          Authorization: env.DOJAH_SECRET_KEY,
          AppId: env.DOJAH_APP_ID,
          ...(body ? { 'Content-Type': 'application/json' } : {})
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15000)
      });
    } catch {
      logProviderFailure({ operation, path: safePath });
      throw ApiError.badGateway('Unable to reach KYC verification provider', 'KYC_PROVIDER_ERROR');
    }

    const payload = await response.json().catch(() => null);
    const errorCode =
      typeof payload?.code === 'string'
        ? payload.code
        : typeof payload?.error === 'string'
          ? payload.error
          : null;
    if (!response.ok) {
      logProviderFailure({ operation, path: safePath, status: response.status, errorCode });
      throw ApiError.badGateway('KYC verification provider request failed', 'KYC_PROVIDER_ERROR');
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      logProviderFailure({ operation, path: safePath, status: response.status });
      throw ApiError.badGateway('KYC verification provider returned an invalid response', 'KYC_PROVIDER_ERROR');
    }
    return payload;
  }

  return {
    name: 'DOJAH',

    async startKyc({ idType, idNumber, user }) {
      const path = getIdentityPath(idType);
      const identifierField = getIdentifierField(idType);
      const query = new URLSearchParams({ [identifierField]: idNumber });
      const payload = await request('GET', `${path}?${query}`, undefined, 'startKyc');
      const entity = payload.entity;
      if (!entity || typeof entity !== 'object' || Array.isArray(entity) || Object.keys(entity).length === 0) {
        logProviderFailure({ operation: 'startKyc', path });
        throw ApiError.badGateway('KYC verification provider returned an invalid identity response', 'KYC_PROVIDER_ERROR');
      }

      return {
        provider: 'DOJAH',
        identityVerified: true,
        status: KYC_STATUSES.IN_PROGRESS,
        providerRef: null,
        verifiedName: {
          firstName: entity.first_name || entity.firstname || user?.firstName || null,
          lastName: entity.last_name || entity.lastname || entity.surname || user?.lastName || null
        },
        reason: null
      };
    },

    async submitLiveness({ image, idType, idNumber }) {
      const identifierField = getIdentifierField(idType);
      const imageBase64 = stripDataUrlPrefix(image);
      const selfiePath = getSelfiePath(idType);
      const selfiePayload = await request(
        'POST',
        selfiePath,
        { [identifierField]: idNumber, selfie_image: imageBase64 },
        'submitSelfieVerification'
      );
      const selfieVerification = selfiePayload.entity?.selfie_verification;
      if (!selfieVerification || typeof selfieVerification.match !== 'boolean') {
        logProviderFailure({ operation: 'submitSelfieVerification', path: selfiePath });
        throw ApiError.badGateway('KYC verification provider returned an invalid selfie response', 'KYC_PROVIDER_ERROR');
      }

      const selfieScore =
        typeof selfieVerification.confidence_value === 'number'
          ? selfieVerification.confidence_value
          : null;
      if (!selfieVerification.match) {
        return {
          provider: 'DOJAH',
          livenessVerified: false,
          status: mapDojahStatus('mismatch'),
          livenessScore: selfieScore,
          providerRef: null,
          reason: 'Selfie did not match the identity record'
        };
      }

      const livenessPath = '/api/v1/ml/liveness';
      const livenessPayload = await request(
        'POST',
        livenessPath,
        { image: imageBase64 },
        'submitLiveness'
      );
      const liveness = livenessPayload.entity?.liveness;
      if (!liveness || typeof liveness.liveness_check !== 'boolean') {
        logProviderFailure({ operation: 'submitLiveness', path: livenessPath });
        throw ApiError.badGateway('KYC verification provider returned an invalid liveness response', 'KYC_PROVIDER_ERROR');
      }

      const livenessScore =
        typeof liveness.liveness_probability === 'number'
          ? liveness.liveness_probability
          : selfieScore;
      return {
        provider: 'DOJAH',
        livenessVerified: liveness.liveness_check,
        status: mapDojahStatus(liveness.liveness_check ? 'completed' : 'failed'),
        livenessScore,
        providerRef: null,
        reason: liveness.liveness_check ? null : 'Liveness check failed'
      };
    },

    async getStatus() {
      return { provider: 'DOJAH' };
    }
  };
}
