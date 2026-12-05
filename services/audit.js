import { AuditLog } from '../models/AuditLog.js';
import { logger as defaultLogger } from '../utils/logger.js';

const SENSITIVE_META_KEYS = new Set([
  'password',
  'confirmpassword',
  'passwordhash',
  'token',
  'accesstoken',
  'refreshtoken',
  'otp',
  'bvn',
  'nin',
  'accountnumber',
  'secret'
]);

function sanitizeMeta(meta) {
  if (!meta || typeof meta !== 'object') {
    return {};
  }
  const clean = {};
  for (const [key, value] of Object.entries(meta)) {
    if (SENSITIVE_META_KEYS.has(key.toLowerCase())) {
      continue;
    }
    clean[key] = value && typeof value === 'object' && !Array.isArray(value) ? sanitizeMeta(value) : value;
  }
  return clean;
}

/**
 * Responsibility: Persist append-only audit trail entries for sensitive auth, rule, and admin actions.
 * Inputs: Actor identity, action name, target entity/id, request metadata, and safe extra context.
 * Outputs: Created AuditLog document (never throws on logging failure unless strict).
 * Dependencies: models/AuditLog.js, utils/logger.js.
 */
export function createAuditService({ AuditLogModel = AuditLog, logger = defaultLogger } = {}) {
  return {
    async record({ actorId = null, role = 'ANONYMOUS', action, entity, entityId = null, ip = null, userAgent = null, requestId = null, meta = {} }) {
      try {
        return await AuditLogModel.create({
          actorId,
          role,
          action,
          entity,
          entityId: entityId ? String(entityId) : null,
          ip,
          userAgent,
          requestId,
          meta: sanitizeMeta(meta),
          at: new Date()
        });
      } catch (err) {
        logger.error({ err: { message: err.message }, action, entity }, 'Failed to persist audit log entry');
        return null;
      }
    }
  };
}
