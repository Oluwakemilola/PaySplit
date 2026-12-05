import { createPaystackAdapter } from './paystack.adapter.js';

/**
 * Responsibility: Expose the PaymentProvider port so core services stay decoupled from Paystack.
 * Inputs: Runtime env and optional test adapter override.
 * Outputs: PaymentProvider implementation.
 * Dependencies: providers/payment/paystack.adapter.js.
 */
export function createPaymentProvider(env, customAdapter = null) {
  if (customAdapter) {
    return customAdapter;
  }
  return createPaystackAdapter(env);
}
