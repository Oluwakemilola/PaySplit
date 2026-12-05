import { IdempotencyKey } from '../models/IdempotencyKey.js';
import { ApiError } from '../utils/ApiError.js';
import { sha256Hex } from '../utils/crypto.js';

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Responsibility: Enforce Idempotency-Key deduplication and payload-consistency checks on money-affecting POSTs.
 * Inputs: Idempotency-Key header, req.user.id, route identifier, and request body/params.
 * Outputs: Replays stored response if key already succeeded, or persists response on completion.
 * Dependencies: models/IdempotencyKey.js, utils/ApiError.js, utils/crypto.js.
 */
export function createIdempotencyMiddleware({ IdempotencyKeyModel = IdempotencyKey } = {}) {
  return async (req, res, next) => {
    const key = req.get('idempotency-key');
    if (!key || typeof key !== 'string' || key.trim().length === 0 || key.trim().length > 128) {
      return next(
        ApiError.badRequest(
          'Idempotency-Key header is required for this operation',
          'IDEMPOTENCY_KEY_REQUIRED'
        )
      );
    }

    const trimmedKey = key.trim();
    const userId = req.user.id;
    const route = `${req.method} ${req.baseUrl}${req.route?.path || req.path}`;
    const requestHash = sha256Hex(JSON.stringify({ params: req.params, body: req.body || {} }));

    const existing = await IdempotencyKeyModel.findOne({
      userId,
      key: trimmedKey,
      route
    }).lean();

    if (existing) {
      if (existing.requestHash !== requestHash) {
        return next(
          ApiError.conflict(
            'Idempotency-Key was already used with a different request payload',
            'IDEMPOTENCY_KEY_REUSED'
          )
        );
      }
      return res.status(existing.statusCode).json(existing.responseBody);
    }

    const originalJson = res.json.bind(res);
    let capturedBody;
    let capturedStatus;

    res.json = (body) => {
      capturedStatus = res.statusCode;
      capturedBody = body;
      return originalJson(body);
    };

    res.on('finish', () => {
      if (capturedBody !== undefined && capturedStatus >= 200 && capturedStatus < 300) {
        IdempotencyKeyModel.create({
          userId,
          key: trimmedKey,
          route,
          requestHash,
          statusCode: capturedStatus,
          responseBody: capturedBody,
          expiresAt: new Date(Date.now() + DEFAULT_TTL_MS)
        }).catch(() => {});
      }
    });

    return next();
  };
}
