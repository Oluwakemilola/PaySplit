import { ApiError } from '../../utils/ApiError.js';
import { createQoreidAdapter } from './qoreid.adapter.js';

/**
 * Responsibility: Route regional KYC verification requests to the appropriate VerificationProvider adapter.
 * Inputs: User country code, runtime env, and optional test adapter overrides.
 * Outputs: VerificationProvider implementation matching the region.
 * Dependencies: providers/kyc/qoreid.adapter.js, utils/ApiError.js.
 */
export function selectKycProvider(country, { env, customAdapters = {} } = {}) {
  const normalizedCountry = String(country || '').trim().toUpperCase();
  if (customAdapters[normalizedCountry]) {
    return customAdapters[normalizedCountry];
  }

  if (normalizedCountry === 'NG') {
    return createQoreidAdapter(env);
  }

  throw ApiError.unprocessable(
    `KYC verification is not yet supported for country "${normalizedCountry || 'UNKNOWN'}"`,
    'UNSUPPORTED_KYC_REGION'
  );
}
