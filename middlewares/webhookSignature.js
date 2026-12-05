import { ApiError } from '../utils/ApiError.js';

/**
 * Responsibility: Verify raw-body HMAC signatures on incoming provider webhooks before route processing.
 * Inputs: Provider verifyWebhookSignature function and req.rawBody / req.headers.
 * Outputs: Calls next() on valid signature or forwards 401 INVALID_WEBHOOK_SIGNATURE.
 * Dependencies: utils/ApiError.js.
 */
export function createWebhookSignatureMiddleware({ verifySignature, providerName = 'provider' }) {
  return (req, _res, next) => {
    if (!req.rawBody || !verifySignature(req.rawBody, req.headers)) {
      return next(
        ApiError.unauthorized(
          `Invalid ${providerName} webhook signature`,
          'INVALID_WEBHOOK_SIGNATURE'
        )
      );
    }
    return next();
  };
}
