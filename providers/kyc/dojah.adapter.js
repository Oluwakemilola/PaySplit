import { KYC_ID_TYPES, KYC_STATUSES } from '../../config/constants.js';
import { ApiError } from '../../utils/ApiError.js';
import { constantTimeEqual } from '../../utils/crypto.js';
import crypto from 'node:crypto';

export function mapDojahStatus(rawStatus) {
  const normalized = String(rawStatus || '').trim().toLowerCase();
  if (['success', 'completed', 'approved', 'verified'].includes(normalized)) {
    return KYC_STATUSES.APPROVED;
  }
  if (['pending', 'in_progress', 'processing'].includes(normalized)) {
    return KYC_STATUSES.PENDING_REVIEW;
  }
  if (['action_required', 'retry'].includes(normalized)) {
    return KYC_STATUSES.ACTION_REQUIRED;
  }
  if (['failed', 'rejected', 'declined'].includes(normalized)) {
    return KYC_STATUSES.REJECTED;
  }
  return KYC_STATUSES.PENDING_REVIEW;
}

/**
 * Responsibility: Adapt PaySplit VerificationProvider operations to Dojah's Nigerian KYC APIs.
 * Inputs: Dojah credentials from env, optional custom fetchFn for tests.
 * Outputs: Normalized KYC identity, liveness, and webhook verification results.
 * Dependencies: config/constants.js, utils/ApiError.js, utils/crypto.js, node:crypto.
 */
export function createDojahAdapter(env, fetchFn = fetch) {
  const baseUrl = env.DOJAH_BASE_URL.replace(/\/$/, '');

  async function request(method, path, body) {
    let res;
    try {
      // Dojah requires AppId and the raw secret key in Authorization without a Bearer prefix.
      res = await fetchFn(`${baseUrl}${path}`, {
        method,
        headers: {
          AppId: env.DOJAH_APP_ID,
          Authorization: env.DOJAH_SECRET_KEY,
          'Content-Type': 'application/json'
        },
        body: body ? JSON.stringify(body) : undefined
      });
    } catch {
      throw ApiError.badGateway('Unable to reach KYC verification provider', 'KYC_PROVIDER_UNAVAILABLE');
    }

    const payload = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, payload };
  }

  return {
    name: 'DOJAH',

    async startKyc({ idType, idNumber }) {
      const endpoint =
        idType === KYC_ID_TYPES.BVN
          ? `/api/v1/kyc/bvn?bvn=${encodeURIComponent(idNumber)}`
          : `/api/v1/kyc/nin?nin=${encodeURIComponent(idNumber)}`;

      const { status, ok, payload } = await request('GET', endpoint);
      if (status >= 500) {
        throw ApiError.badGateway('KYC provider returned a server error', 'KYC_PROVIDER_ERROR');
      }

      const entity = payload?.entity;
      if (!ok || !entity) {
        return {
          provider: 'DOJAH',
          identityVerified: false,
          status: KYC_STATUSES.ACTION_REQUIRED,
          providerRef: null,
          verifiedName: null,
          reason: payload?.error || 'Identity number could not be verified'
        };
      }

      return {
        provider: 'DOJAH',
        identityVerified: true,
        status: KYC_STATUSES.IN_PROGRESS,
        providerRef: entity.reference_id || null,
        verifiedName: {
          firstName: entity.first_name || entity.firstname || null,
          lastName: entity.last_name || entity.lastname || null
        },
        reason: null
      };
    },

    async submitLiveness({ image }) {
      const { status, ok, payload } = await request('POST', '/api/v1/ml/liveness', { image });
      if (status >= 500) {
        throw ApiError.badGateway('KYC liveness check failed upstream', 'KYC_PROVIDER_ERROR');
      }

      const entity = payload?.entity || {};
      const livenessFlag =
        entity?.liveness?.liveness_check ?? entity?.selfie?.status ?? (ok && !payload?.error);
      const livenessScore =
        entity?.liveness?.liveness_probability ?? entity?.liveness_score ?? null;

      if (!ok || livenessFlag === false) {
        return {
          provider: 'DOJAH',
          livenessVerified: false,
          status: KYC_STATUSES.ACTION_REQUIRED,
          livenessScore,
          providerRef: payload?.reference_id || null,
          reason: payload?.error || 'Liveness check failed; please retry with a clearer selfie'
        };
      }

      return {
        provider: 'DOJAH',
        livenessVerified: true,
        status: KYC_STATUSES.APPROVED,
        livenessScore,
        providerRef: payload?.reference_id || null,
        reason: null
      };
    },

    async getStatus() {
      return {
        provider: 'DOJAH',
        supported: false
      };
    },

    verifyWebhookSignature(rawBody, headers = {}) {
      const signature = headers['x-dojah-signature'];
      const secret = env.DOJAH_WEBHOOK_SECRET || env.DOJAH_SECRET_KEY;
      if (!signature || !secret || !rawBody) {
        return false;
      }
      const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
      return constantTimeEqual(expected, String(signature).trim().toLowerCase());
    },

    parseWebhook(payload = {}) {
      const mappedStatus = mapDojahStatus(payload.verification_status || payload.status);
      const selfie = payload.data?.selfie || {};
      return {
        eventId: payload.reference_id ? String(payload.reference_id) : null,
        providerRef: payload.reference_id ? String(payload.reference_id) : null,
        status: mappedStatus,
        livenessVerified:
          typeof selfie.status === 'boolean' ? selfie.status : mappedStatus === KYC_STATUSES.APPROVED,
        livenessScore: selfie.liveness_score ?? null,
        reason: selfie.message || null
      };
    }
  };
}
