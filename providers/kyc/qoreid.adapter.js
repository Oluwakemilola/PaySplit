import crypto from 'node:crypto';
import { KYC_ID_TYPES, KYC_STATUSES } from '../../config/constants.js';
import { ApiError } from '../../utils/ApiError.js';
import { constantTimeEqual, maskLast4 } from '../../utils/crypto.js';
import { logger as defaultLogger } from '../../utils/logger.js';

export function mapQoreidStatus(rawStatus) {
  const normalized = String(rawStatus || '').trim().toLowerCase();
  if (['verified', 'exact_match', 'approved', 'success', 'completed', 'complete'].includes(normalized)) {
    return KYC_STATUSES.APPROVED;
  }
  if (['pending', 'in_progress', 'processing', 'partial_match'].includes(normalized)) {
    return KYC_STATUSES.PENDING_REVIEW;
  }
  if (['action_required', 'retry', 'mismatch', 'not_found'].includes(normalized)) {
    return KYC_STATUSES.ACTION_REQUIRED;
  }
  if (['failed', 'rejected', 'declined'].includes(normalized)) {
    return KYC_STATUSES.REJECTED;
  }
  return KYC_STATUSES.PENDING_REVIEW;
}

function stripDataUrlPrefix(image) {
  const raw = String(image || '').trim();
  const match = raw.match(/^data:[^;]+;base64,(.*)$/i);
  return match ? match[1] : raw;
}

/**
 * Responsibility: Adapt PaySplit VerificationProvider operations to QoreID Nigerian identity and biometric APIs.
 * Inputs: QOREID_CLIENT_ID, QOREID_SECRET, QOREID_BASE_URL from env, plus optional fetchFn for tests.
 * Outputs: Normalized KYC identity, face-verification liveness, and webhook verification results.
 * Dependencies: config/constants.js, utils/ApiError.js, utils/crypto.js, node:crypto.
 */
export function createQoreidAdapter(env, fetchFn = fetch, { logger = defaultLogger } = {}) {
  const baseUrl = env.QOREID_BASE_URL.replace(/\/$/, '');
  let cachedToken = null;
  let tokenExpiresAt = 0;

  function logProviderFailure({ operation, path, status, payload, rawStatus = null }) {
    logger.warn(
      {
        provider: 'QOREID',
        operation,
        path,
        httpStatus: status,
        errorCode: payload?.code || payload?.error || payload?.statusCode || null,
        providerStatus: rawStatus || null,
        message: payload?.message || null
      },
      'QoreID verification call failed'
    );
  }

  async function fetchAccessToken(forceRefresh = false) {
    if (!forceRefresh && cachedToken && Date.now() < tokenExpiresAt) {
      return cachedToken;
    }

    let res;
    try {
      res = await fetchFn(`${baseUrl}/token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({
          clientId: env.QOREID_CLIENT_ID,
          secret: env.QOREID_SECRET
        })
      });
    } catch {
      throw ApiError.badGateway('Unable to reach QoreID authentication endpoint', 'KYC_PROVIDER_UNAVAILABLE');
    }

    const payload = await res.json().catch(() => ({}));
    if (!res.ok || !payload?.accessToken) {
      logProviderFailure({
        operation: 'token',
        path: '/token',
        status: res.status,
        payload
      });
      throw ApiError.badGateway(
        payload?.message || 'QoreID authentication failed',
        'KYC_PROVIDER_ERROR'
      );
    }

    const ttlSeconds = Number(payload.expiresIn || 3600);
    // Refresh 60 seconds early so borderline expiry never fails an in-flight KYC verification.
    const bufferMs = Math.max(ttlSeconds - 60, 30) * 1000;
    cachedToken = payload.accessToken;
    tokenExpiresAt = Date.now() + bufferMs;
    return cachedToken;
  }

  async function request(method, path, body) {
    let token = await fetchAccessToken(false);

    const doFetch = async (bearer) => {
      try {
        return await fetchFn(`${baseUrl}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${bearer}`,
            'Content-Type': 'application/json',
            Accept: 'application/json'
          },
          body: body ? JSON.stringify(body) : undefined
        });
      } catch {
        throw ApiError.badGateway('Unable to reach KYC verification provider', 'KYC_PROVIDER_UNAVAILABLE');
      }
    };

    let res = await doFetch(token);
    if (res.status === 401) {
      token = await fetchAccessToken(true);
      res = await doFetch(token);
    }

    const payload = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, payload };
  }

  return {
    name: 'QOREID',

    async startKyc({ idType, idNumber, user }) {
      const prefix =
        idType === KYC_ID_TYPES.BVN ? '/v1/ng/identities/bvn-basic' : '/v1/ng/identities/nin';
      const endpoint = `${prefix}/${encodeURIComponent(idNumber)}`;
      const maskedPath = `${prefix}/${maskLast4(idNumber)}`;

      const { status, ok, payload } = await request('POST', endpoint, {
        firstname: user?.firstName || '',
        lastname: user?.lastName || ''
      });

      if (status >= 500) {
        logProviderFailure({ operation: 'startKyc', path: maskedPath, status, payload });
        throw ApiError.badGateway('KYC provider returned a server error', 'KYC_PROVIDER_ERROR');
      }

      const rawStatus =
        payload?.status?.status ||
        payload?.summary?.bvn_check?.status ||
        payload?.summary?.nin_check?.status;
      const mapped = mapQoreidStatus(rawStatus);
      const recordBlock = payload?.bvn || payload?.nin || payload || {};
      const identityVerified = Boolean(ok && mapped === KYC_STATUSES.APPROVED);

      if (!identityVerified) {
        logProviderFailure({ operation: 'startKyc', path: maskedPath, status, payload, rawStatus });
        return {
          provider: 'QOREID',
          identityVerified: false,
          status: ok ? mapped : KYC_STATUSES.ACTION_REQUIRED,
          providerRef: payload?.id ? String(payload.id) : null,
          verifiedName: null,
          reason: payload?.message || 'Identity number could not be verified'
        };
      }

      return {
        provider: 'QOREID',
        identityVerified: true,
        status: KYC_STATUSES.IN_PROGRESS,
        providerRef: payload?.id ? String(payload.id) : null,
        verifiedName: {
          firstName: recordBlock.firstname || user?.firstName || null,
          lastName: recordBlock.lastname || user?.lastName || null
        },
        reason: null
      };
    },

    async submitLiveness({ image, idType, idNumber }) {
      const endpoint =
        idType === KYC_ID_TYPES.BVN
          ? '/v1/ng/identities/face-verification/bvn'
          : '/v1/ng/identities/face-verification/nin';

      const body = { idNumber };
      if (/^https?:\/\//i.test(String(image || '').trim())) {
        body.photoUrl = String(image).trim();
      } else {
        body.photoBase64 = stripDataUrlPrefix(image);
      }

      const { status, ok, payload } = await request('POST', endpoint, body);
      if (status >= 500) {
        logProviderFailure({ operation: 'submitLiveness', path: endpoint, status, payload });
        throw ApiError.badGateway('KYC biometric verification failed upstream', 'KYC_PROVIDER_ERROR');
      }

      const verification = payload?.verification || {};
      const rawStatus =
        verification.status ||
        payload?.summary?.face_verification_check?.status ||
        payload?.status?.status;
      const mapped = verification.match === true ? KYC_STATUSES.APPROVED : mapQoreidStatus(rawStatus);
      const livenessVerified = Boolean(ok && mapped === KYC_STATUSES.APPROVED);
      const livenessScore =
        typeof verification.confidenceScore === 'number' ? verification.confidenceScore : null;

      if (!livenessVerified) {
        logProviderFailure({ operation: 'submitLiveness', path: endpoint, status, payload, rawStatus });
      }

      return {
        provider: 'QOREID',
        livenessVerified,
        status: livenessVerified ? KYC_STATUSES.APPROVED : ok ? mapped : KYC_STATUSES.ACTION_REQUIRED,
        livenessScore,
        providerRef: payload?.id ? String(payload.id) : null,
        reason: livenessVerified ? null : payload?.message || 'Face verification failed'
      };
    },

    async getStatus() {
      return { provider: 'QOREID' };
    },

    verifyWebhookSignature(rawBody, headers) {
      const signature = headers['x-verifyme-signature'] || headers['x-qoreid-signature'];
      if (!signature || !env.QOREID_SECRET) {
        return false;
      }
      const computed = crypto
        .createHmac('sha512', env.QOREID_SECRET)
        .update(rawBody)
        .digest('hex');
      return constantTimeEqual(String(signature), computed);
    },

    parseWebhook(payload) {
      const ref = payload?.id || payload?.customerReference || payload?.reference || null;
      const rawStatus =
        payload?.status?.status ||
        payload?.verification?.status ||
        (typeof payload?.status === 'string' ? payload.status : null);
      const mappedStatus = mapQoreidStatus(rawStatus);
      const livenessScore =
        typeof payload?.verification?.confidenceScore === 'number'
          ? payload.verification.confidenceScore
          : null;

      return {
        provider: 'QOREID',
        providerRef: ref ? String(ref) : null,
        status: mappedStatus,
        livenessVerified: mappedStatus === KYC_STATUSES.APPROVED,
        livenessScore,
        reason: payload?.reason || payload?.message || null
      };
    }
  };
}
