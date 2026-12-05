import { KYC_STATUSES } from '../config/constants.js';
import { ApiError } from '../utils/ApiError.js';

/**
 * Responsibility: Gate financial endpoints so only KYC-approved users can execute restricted actions.
 * Inputs: req.user populated by authenticate middleware.
 * Outputs: Calls next() when kycStatus is APPROVED, else forwards 403 KYC_NOT_APPROVED.
 * Dependencies: config/constants.js, utils/ApiError.js.
 */
export function requireKycApproved(req, _res, next) {
  if (!req.user) {
    return next(ApiError.unauthorized('Authentication required', 'UNAUTHORIZED'));
  }
  if (req.user.kycStatus !== KYC_STATUSES.APPROVED) {
    return next(
      ApiError.forbidden(
        'Complete identity and liveness verification before performing this action',
        'KYC_NOT_APPROVED'
      )
    );
  }
  return next();
}
