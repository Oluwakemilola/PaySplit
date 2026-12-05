import { ApiError } from '../utils/ApiError.js';

/**
 * Responsibility: Require verified email status before profile setup, KYC, or configuration actions.
 * Inputs: req.user populated by authenticate middleware.
 * Outputs: Calls next() if emailVerified is true, else forwards 403 EMAIL_NOT_VERIFIED.
 * Dependencies: utils/ApiError.js.
 */
export function requireEmailVerified(req, _res, next) {
  if (!req.user) {
    return next(ApiError.unauthorized('Authentication required', 'UNAUTHORIZED'));
  }
  if (!req.user.emailVerified) {
    return next(
      ApiError.forbidden('Verify your email address before continuing', 'EMAIL_NOT_VERIFIED')
    );
  }
  return next();
}
