import crypto from 'node:crypto';
import { CURRENCY_NGN, SALARY_ACCOUNT_STATUSES, TRANSFER_STATUSES } from '../../config/constants.js';
import { ApiError } from '../../utils/ApiError.js';
import { constantTimeEqual } from '../../utils/crypto.js';

export function mapPaystackTransferStatus(rawStatus) {
  const normalized = String(rawStatus || '').trim().toLowerCase();
  if (normalized === 'success') {
    return TRANSFER_STATUSES.SUCCESS;
  }
  if (normalized === 'reversed') {
    return TRANSFER_STATUSES.REVERSED;
  }
  if (normalized === 'failed' || normalized === 'abandoned') {
    return TRANSFER_STATUSES.FAILED;
  }
  if (normalized === 'pending' || normalized === 'otp') {
    return TRANSFER_STATUSES.PROCESSING;
  }
  return TRANSFER_STATUSES.UNCERTAIN;
}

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
      if (res.status >= 400 && res.status < 500) {
        const err = ApiError.unprocessable(
          payload?.message || 'Payment provider rejected the request details',
          'PROVIDER_VALIDATION_ERROR'
        );
        err.providerStatus = res.status;
        throw err;
      }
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

    async listBanks({ country = 'nigeria' } = {}) {
      const data = await request('GET', `/bank?country=${encodeURIComponent(country)}`);
      const list = Array.isArray(data) ? data : [];
      return list
        .filter((bank) => bank.active !== false)
        .map((bank) => ({
          name: bank.name,
          code: String(bank.code),
          slug: bank.slug || null,
          type: bank.type || 'nuban',
          currency: bank.currency || CURRENCY_NGN
        }));
    },

    async resolveAccount({ accountNumber, bankCode }) {
      try {
        const data = await request(
          'GET',
          `/bank/resolve?account_number=${encodeURIComponent(accountNumber)}&bank_code=${encodeURIComponent(bankCode)}`
        );
        return {
          accountNumber: String(data.account_number || accountNumber),
          accountName: data.account_name,
          bankCode: String(bankCode)
        };
      } catch (err) {
        if (err instanceof ApiError && err.code === 'PROVIDER_VALIDATION_ERROR') {
          throw ApiError.unprocessable(
            err.message || 'Could not resolve bank account details',
            'INVALID_BANK_ACCOUNT'
          );
        }
        throw err;
      }
    },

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
    },

    async createRecipient({ name, accountNumber, bankCode, currency = CURRENCY_NGN }) {
      const data = await request('POST', '/transferrecipient', {
        type: 'nuban',
        name,
        account_number: accountNumber,
        bank_code: bankCode,
        currency
      });
      return {
        recipientCode: data.recipient_code
      };
    },

    async initializeTestPayin({ email, amount, reference, metadata = {} }) {
      const data = await request('POST', '/transaction/initialize', {
        email,
        amount,
        reference,
        currency: CURRENCY_NGN,
        metadata
      });
      return {
        reference: data.reference || reference,
        authorizationUrl: data.authorization_url || null,
        accessCode: data.access_code || null
      };
    },

    async initiateTransfer({ amount, recipientCode, reference, reason }) {
      let res;
      try {
        res = await fetchFn(`${baseUrl}/transfer`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            source: 'balance',
            amount,
            recipient: recipientCode,
            reference,
            reason
          }),
          signal: AbortSignal.timeout(15000)
        });
      } catch {
        // Network timeouts leave provider state unknown; mark UNCERTAIN so verify-first reconciles it.
        return {
          status: TRANSFER_STATUSES.UNCERTAIN,
          providerTransferCode: null,
          reason: 'Transfer request timed out or failed to reach provider'
        };
      }

      const payload = await res.json().catch(() => ({}));
      if (res.status >= 500) {
        return {
          status: TRANSFER_STATUSES.UNCERTAIN,
          providerTransferCode: null,
          reason: payload?.message || 'Provider returned 5xx during transfer initiation'
        };
      }
      if (!res.ok || payload?.status === false) {
        return {
          status: TRANSFER_STATUSES.FAILED,
          providerTransferCode: null,
          reason: payload?.message || 'Transfer rejected by provider'
        };
      }

      const data = payload.data || {};
      return {
        status: mapPaystackTransferStatus(data.status),
        providerTransferCode: data.transfer_code || null,
        reason: data.reason || null
      };
    },

    async verifyTransfer(reference) {
      let res;
      try {
        res = await fetchFn(`${baseUrl}/transfer/verify/${encodeURIComponent(reference)}`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}`,
            'Content-Type': 'application/json'
          },
          signal: AbortSignal.timeout(15000)
        });
      } catch {
        return { found: false, uncertain: true };
      }

      if (res.status === 404) {
        return { found: false, uncertain: false };
      }

      const payload = await res.json().catch(() => ({}));
      if (res.status >= 500) {
        return { found: false, uncertain: true };
      }
      if (!res.ok || payload?.status === false || !payload?.data) {
        return { found: false, uncertain: false };
      }

      const data = payload.data;
      return {
        found: true,
        uncertain: false,
        status: mapPaystackTransferStatus(data.status),
        transferCode: data.transfer_code || null,
        amount: typeof data.amount === 'number' ? data.amount : null,
        reason: data.reason || null
      };
    },

    parseWebhook(payload = {}) {
      const eventName = String(payload.event || '');
      const data = payload.data || {};
      const baseId = data.id || data.reference || data.transfer_code || data.customer?.customer_code || '';
      const eventId = `${eventName}:${baseId}`;

      if (eventName === 'charge.success') {
        return {
          kind: 'PAY_IN',
          eventId,
          eventType: eventName,
          providerReference: String(data.reference || ''),
          amount: Number(data.amount || 0),
          currency: data.currency || CURRENCY_NGN,
          accountNumber:
            data.authorization?.receiver_bank_account_number ||
            data.metadata?.receiverAccountNumber ||
            null,
          customerCode: data.customer?.customer_code || null,
          metadata: data.metadata || {}
        };
      }

      if (
        eventName === 'transfer.success' ||
        eventName === 'transfer.failed' ||
        eventName === 'transfer.reversed'
      ) {
        return {
          kind: 'TRANSFER',
          eventId,
          eventType: eventName,
          reference: String(data.reference || ''),
          transferCode: data.transfer_code || null,
          status: mapPaystackTransferStatus(eventName.split('.')[1]),
          amount: Number(data.amount || 0),
          reason: data.reason || data.failures || null
        };
      }

      if (
        eventName === 'dedicatedaccount.assign.success' ||
        eventName === 'dedicatedaccount.assign.failed'
      ) {
        return {
          kind: 'DVA_ASSIGN',
          eventId,
          eventType: eventName,
          status: eventName.endsWith('success')
            ? SALARY_ACCOUNT_STATUSES.ACTIVE
            : SALARY_ACCOUNT_STATUSES.FAILED,
          customerCode: data.customer?.customer_code || null,
          accountNumber: data.dedicated_account?.account_number || null,
          accountName: data.dedicated_account?.account_name || null,
          bankName: data.dedicated_account?.bank?.name || null,
          reason: data.reason || null
        };
      }

      return {
        kind: 'IGNORED',
        eventId,
        eventType: eventName
      };
    }
  };
}
