import crypto from 'node:crypto';
import { CURRENCY_NGN, SALARY_ACCOUNT_STATUSES } from '../../config/constants.js';
import { ApiError } from '../../utils/ApiError.js';
import { constantTimeEqual } from '../../utils/crypto.js';

/**
 * Responsibility: Adapt PaySplit PaymentProvider operations to Paystack REST and webhook APIs.
 * Inputs: Paystack credentials from env and optional custom fetchFn for tests.
 * Outputs: Normalized customer, dedicated virtual account, and webhook verification results.
 * Dependencies: config/constants.js, utils/ApiError.js, utils/crypto.js, node:crypto.
 */
export function createPaystackAdapter(env, fetchFn = fetch) {
  const baseUrl = env.PAYSTACK_BASE_URL.replace(/\/$/, '');
  const isTestKey = env.PAYSTACK_SECRET_KEY.startsWith('sk_test_');

  async function request(method, path, body) {
    let res;
    try {
      res = await fetchFn(`${baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}`,
          'Content-Type': 'application/json'
        },
        body: body ? JSON.stringify(body) : undefined
      });
    } catch {
      throw ApiError.badGateway('Unable to reach payment provider', 'PAYMENT_PROVIDER_UNAVAILABLE');
    }

    const payload = await res.json().catch(() => ({}));
    if (!res.ok || payload?.status === false) {
      throw ApiError.badGateway(
        payload?.message || 'Payment provider rejected the request',
        'PAYMENT_PROVIDER_ERROR',
        { statusCode: res.status }
      );
    }
    return payload.data;
  }

  return {
    name: 'PAYSTACK',

    async createCustomer({ email, firstName, lastName, phone }) {
      const data = await request('POST', '/customer', {
        email,
        first_name: firstName,
        last_name: lastName,
        phone
      });
      return {
        providerCustomerCode: data.customer_code,
        providerCustomerId: data.id ? String(data.id) : null
      };
    },

    async createCollectionAccount({ customerCode, preferredBank }) {
      const bankSlug = preferredBank || (isTestKey ? 'test-bank' : 'titan-paystack');
      const data = await request('POST', '/dedicated_account', {
        customer: customerCode,
        preferred_bank: bankSlug
      });

      const isAssigned = data.assigned !== false && Boolean(data.account_number);
      return {
        provider: 'PAYSTACK',
        providerAccountId: data.id ? String(data.id) : null,
        accountName: data.account_name || null,
        accountNumber: data.account_number || null,
        bankName: data.bank?.name || null,
        bankSlug: data.bank?.slug || bankSlug,
        currency: data.currency || CURRENCY_NGN,
        status: isAssigned ? SALARY_ACCOUNT_STATUSES.ACTIVE : SALARY_ACCOUNT_STATUSES.PENDING,
        nextStep: isAssigned ? null : 'Collection account assignment is pending provider confirmation'
      };
    },

    verifyWebhookSignature(rawBody, headers = {}) {
      const header = headers['x-paystack-signature'] || headers['paystack-signature'];
      if (!header || !rawBody) {
        return false;
      }

      let candidateHex = String(header).trim();
      if (candidateHex.includes('v1=')) {
        const v1 = candidateHex
          .split(',')
          .map((part) => part.trim())
          .find((part) => part.startsWith('v1='));
        candidateHex = v1 ? v1.slice(3) : '';
      }

      const expectedHex = crypto
        .createHmac('sha512', env.PAYSTACK_SECRET_KEY)
        .update(rawBody)
        .digest('hex');

      return constantTimeEqual(expectedHex, candidateHex.toLowerCase());
    }
  };
}
