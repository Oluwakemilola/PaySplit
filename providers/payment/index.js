import { createPaystackAdapter } from './paystack.adapter.js';
import { createMockDvaAdapter } from './mockDva.adapter.js';
import { logger } from '../../utils/logger.js';

/**
 * Responsibility: Expose the PaymentProvider port so core services stay decoupled from Paystack.
 * Inputs: Runtime env and optional test adapter override.
 * Outputs: PaymentProvider implementation.
 * Dependencies: providers/payment/paystack.adapter.js.
 */
export function createPaymentProvider(env, customAdapter = null) {
  const provider = customAdapter || createPaystackAdapter(env);
  if (!env.MOCK_PAYSTACK_DVA) {
    return provider;
  }

  logger.warn('MOCK_PAYSTACK_DVA enabled: salary accounts are simulated and cannot receive bank transfers');
  return createMockDvaAdapter(provider);
}
