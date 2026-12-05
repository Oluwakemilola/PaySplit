import { ApiError } from '../utils/ApiError.js';

/**
 * Responsibility: Enforce role-based access control on protected routes.
 * Inputs: Allowed role strings and req.user populated by authenticate middleware.
 * Outputs: Calls next() if permitted, or forwards 403 ApiError.
 * Dependencies: utils/ApiError.js.
 */
export function requireRole(...allowedRoles) {
  return (req, _res, next) => {
    if (!req.user) {
      return next(ApiError.unauthorized('Authentication required', 'UNAUTHORIZED'));
    }
    if (!allowedRoles.includes(req.user.role)) {
      return next(ApiError.forbidden('You do not have permission to access this resource', 'FORBIDDEN'));
    }
    return next();
  };
}
