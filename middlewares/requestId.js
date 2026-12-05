import crypto from 'node:crypto';
import { logger } from '../utils/logger.js';

/**
 * Responsibility: Ensure every HTTP request carries a unique correlation ID and child logger.
 * Inputs: Incoming Express req/res (reads optional X-Request-Id header).
 * Outputs: Sets req.requestId, req.log, and X-Request-Id response header.
 * Dependencies: node:crypto, utils/logger.js.
 */
export function requestIdMiddleware(req, res, next) {
  const incomingId = req.get('x-request-id');
  const requestId =
    typeof incomingId === 'string' && incomingId.trim().length > 0 && incomingId.trim().length <= 128
      ? incomingId.trim()
      : crypto.randomUUID();

  req.requestId = requestId;
  req.log = logger.child({ requestId });
  res.setHeader('X-Request-Id', requestId);
  next();
}
