import crypto from 'node:crypto';
import { CURRENCY_NGN, SALARY_ACCOUNT_STATUSES } from '../../config/constants.js';

function hashValue(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

/**
 * Responsibility: Replace only customer/DVA creation with deterministic development mock data.
 * The returned account is fictional and cannot receive real bank transfers.
 */
export function createMockDvaAdapter(paymentProvider) {
  return {
    ...paymentProvider,

    async createCustomer({ email }) {
      const customerHash = hashValue(String(email || '').trim().toLowerCase());
      return {
        providerCustomerCode: `MOCK_CUS_${customerHash.slice(0, 16)}`,
        providerCustomerId: null
      };
    },

    async createCollectionAccount({ customerCode }) {
      if (!customerCode) {
        throw new Error('Mock DVA provisioning requires a customer code');
      }

      const accountHash = hashValue(customerCode);
      const accountSuffix = (Number.parseInt(accountHash.slice(0, 8), 16) % 10_000_000)
        .toString()
        .padStart(7, '0');

      return {
        provider: 'MOCK',
        providerAccountId: `mock-dva-${accountHash.slice(0, 16)}`,
        accountName: 'PAYSPLIT MOCK ACCOUNT',
        accountNumber: `999${accountSuffix}`,
        bankName: 'PaySplit Test Bank (MOCK)',
        bankSlug: 'paysplit-mock',
        currency: CURRENCY_NGN,
        status: SALARY_ACCOUNT_STATUSES.ACTIVE,
        nextStep: 'MOCK_ONLY_NOT_A_REAL_ACCOUNT'
      };
    }
  };
}
