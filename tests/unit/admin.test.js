import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import {
  KYC_STATUSES,
  ROLES,
  SALARY_ACCOUNT_STATUSES,
  SALARY_PAYMENT_SOURCES
} from '../../config/constants.js';
import { createAdminService, evaluatePayinEligibility } from '../../services/admin.js';

describe('Phase 8: Admin service, pay-in eligibility, audit logging, and masking', () => {
  it('evaluates pay-in eligibility accurately with clear rejection reasons', () => {
    assert.deepEqual(evaluatePayinEligibility({ emailVerified: false }, null), {
      eligible: false,
      reason: 'EMAIL_NOT_VERIFIED'
    });
    assert.deepEqual(
      evaluatePayinEligibility({ emailVerified: true, kycStatus: KYC_STATUSES.PENDING_REVIEW }, null),
      { eligible: false, reason: 'KYC_NOT_APPROVED' }
    );
    assert.deepEqual(
      evaluatePayinEligibility({ emailVerified: true, kycStatus: KYC_STATUSES.APPROVED }, null),
      { eligible: false, reason: 'SALARY_ACCOUNT_NOT_PROVISIONED' }
    );
    assert.deepEqual(
      evaluatePayinEligibility(
        { emailVerified: true, kycStatus: KYC_STATUSES.APPROVED },
        { status: SALARY_ACCOUNT_STATUSES.PENDING }
      ),
      { eligible: false, reason: 'SALARY_ACCOUNT_PENDING' }
    );
    assert.deepEqual(
      evaluatePayinEligibility(
        { emailVerified: true, kycStatus: KYC_STATUSES.APPROVED },
        { status: SALARY_ACCOUNT_STATUSES.ACTIVE }
      ),
      { eligible: true, reason: null }
    );
  });

  it('blocks ineligible admin pay-ins, audits eligible pay-in runs, and masks PII in user detail', async () => {
    const audits = [];
    const runs = [];
    const users = [
      {
        _id: 'admin-1',
        firstName: 'Chief',
        lastName: 'Admin',
        email: 'admin@paysplit.local',
        role: ROLES.ADMIN,
        emailVerified: true,
        kycStatus: KYC_STATUSES.NOT_STARTED
      },
      {
        _id: 'user-ineligible',
        firstName: 'Unverified',
        lastName: 'User',
        email: 'unverified@example.com',
        role: ROLES.USER,
        emailVerified: true,
        kycStatus: KYC_STATUSES.IN_PROGRESS
      },
      {
        _id: 'user-eligible',
        firstName: 'Ada',
        lastName: 'Obi',
        email: 'ada@example.com',
        role: ROLES.USER,
        emailVerified: true,
        kycStatus: KYC_STATUSES.APPROVED
      }
    ];
    const accounts = [
      {
        _id: 'sa-1',
        userId: 'user-eligible',
        status: SALARY_ACCOUNT_STATUSES.ACTIVE,
        accountName: 'PAYSPLIT/ADA OBI',
        accountNumber: '9912345678',
        bankName: 'Test Bank'
      }
    ];

    function wrapFind(list) {
      return {
        sort() { return this; },
        skip(n) { list = list.slice(n); return this; },
        limit(n) { list = list.slice(0, n); return this; },
        select() { return this; },
        lean: async () => list
      };
    }

    let payinInitCalls = 0;
    const adminService = createAdminService({
      UserModel: {
        findById(id) {
          return { lean: async () => users.find((u) => u._id === id) || null };
        },
        find() {
          return wrapFind(users.filter((u) => u.role === ROLES.USER));
        },
        async countDocuments(filter) {
          return users.filter((u) => {
            if (filter.role && u.role !== filter.role) return false;
            if (filter.kycStatus === KYC_STATUSES.APPROVED) return u.kycStatus === KYC_STATUSES.APPROVED;
            if (filter.kycStatus?.$ne) return u.kycStatus !== filter.kycStatus.$ne;
            return true;
          }).length;
        },
        findOneAndUpdate(filter, update) {
          const target = users.find((u) => u._id === filter._id && u.role === filter.role);
          if (target) Object.assign(target, update.$set);
          return { lean: async () => target || null };
        }
      },
      KycRecordModel: {
        findOne: () => ({
          lean: async () => ({
            provider: 'QOREID',
            idType: 'BVN',
            idNumberMasked: '*******2222',
            idNumberEncrypted: 'RAW_CIPHER',
            status: 'APPROVED'
          })
        })
      },
      SalaryAccountModel: {
        findOne: (filter) => ({
          lean: async () => accounts.find((a) => a.userId === filter.userId) || null
        }),
        find: () => wrapFind(accounts)
      },
      SalaryPaymentModel: {
        find: () => wrapFind([]),
        aggregate: async () => [
          { _id: SALARY_PAYMENT_SOURCES.PROVIDER, totalAmount: 60_000_000, count: 1 },
          { _id: SALARY_PAYMENT_SOURCES.ADMIN_TEST, totalAmount: 10_000_000, count: 1 }
        ]
      },
      WalletModel: { find: () => wrapFind([]) },
      BeneficiaryModel: {
        find: () =>
          wrapFind([
            {
              _id: 'b1',
              name: 'Mum',
              category: 'FAMILY',
              bankName: 'GTBank',
              accountNumberMasked: '******6789',
              accountNumberEncrypted: 'RAW_ACC_CIPHER'
            }
          ])
      },
      SplitRuleModel: { find: () => wrapFind([]) },
      SplitExecutionModel: { find: () => wrapFind([]) },
      AdminPayinRunModel: {
        async create(doc) {
          const saved = { _id: doc._id || crypto.randomUUID(), createdAt: new Date(), ...doc };
          runs.push(saved);
          return saved;
        }
      },
      ledgerService: {
        async getWalletSummary() {
          return { availableBalance: 0 };
        }
      },
      paymentProvider: {
        async initializeTestPayin({ reference }) {
          payinInitCalls += 1;
          return { reference, authorizationUrl: 'https://checkout.paystack.com/test' };
        }
      },
      auditService: {
        async record(entry) {
          audits.push(entry);
        }
      }
    });

    const stats = await adminService.getStats();
    assert.equal(stats.totalUsers, 2);
    assert.equal(stats.verifiedUsers, 1);
    assert.equal(stats.unverifiedUsers, 1);
    assert.equal(stats.totalConfirmedSalaryKobo, 60_000_000);
    assert.equal(stats.adminTestSalaryKobo, 10_000_000);

    // Ineligible user rejected with 422 and exact reason.
    await assert.rejects(
      () =>
        adminService.initiateAdminPayin({
          adminId: 'admin-1',
          targetUserId: 'user-ineligible',
          amount: 50_000_000
        }),
      (err) => err.statusCode === 422 && err.details?.reason === 'KYC_NOT_APPROVED'
    );
    assert.equal(payinInitCalls, 0);

    // Eligible user initiates PENDING pay-in run via provider and records audit.
    const run = await adminService.initiateAdminPayin({
      adminId: 'admin-1',
      targetUserId: 'user-eligible',
      amount: 50_000_000
    });
    assert.equal(run.status, 'PENDING');
    assert.equal(payinInitCalls, 1);
    assert.ok(audits.some((a) => a.action === 'ADMIN_PAYIN_INITIATED'));

    // Detail masks KYC ID and beneficiary account numbers.
    const detail = await adminService.getUserDetail('user-eligible');
    const serialized = JSON.stringify(detail);
    assert.equal(serialized.includes('RAW_CIPHER'), false);
    assert.equal(serialized.includes('RAW_ACC_CIPHER'), false);
    assert.equal(detail.kyc.idNumberMasked, '*******2222');
    assert.equal(detail.beneficiaries[0].accountNumberMasked, '******6789');

    // Admin profile update audited.
    const updatedAdmin = await adminService.updateAdminMe('admin-1', { firstName: 'Lead' });
    assert.equal(updatedAdmin.firstName, 'Lead');
    assert.ok(audits.some((a) => a.action === 'ADMIN_PROFILE_UPDATED'));
  });
});
