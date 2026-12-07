import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import { KYC_ID_TYPES, KYC_STATUSES, SALARY_ACCOUNT_STATUSES } from '../../config/constants.js';
import { requireKycApproved } from '../../middlewares/requireKycApproved.js';
import { createDojahAdapter, mapDojahStatus } from '../../providers/kyc/dojah.adapter.js';
import { selectKycProvider } from '../../providers/kyc/index.js';
import { createPaymentProvider } from '../../providers/payment/index.js';
import { createPaystackAdapter } from '../../providers/payment/paystack.adapter.js';
import { createKycService } from '../../services/kyc.js';
import { createSalaryAccountService } from '../../services/salaryAccount.js';
import { decryptSensitive } from '../../utils/crypto.js';
import { buildTestEnv } from '../helpers/testApp.js';

describe('Phase 3: KYC, Dojah/Paystack adapters, eligibility, and SalaryAccount', () => {
  it('creates a clearly labeled deterministic mock salary account without calling the real DVA API', async () => {
    let realCustomerCalls = 0;
    let realDvaCalls = 0;
    const env = buildTestEnv({ NODE_ENV: 'production', MOCK_PAYSTACK_DVA: 'true' });
    const mockProvider = createPaymentProvider(env, {
      name: 'PAYSTACK',
      async createCustomer() {
        realCustomerCalls += 1;
        throw new Error('Mock customer creation should not call Paystack');
      },
      async createCollectionAccount() {
        realDvaCalls += 1;
        throw new Error('Mock DVA creation should not call Paystack');
      },
      async createRecipient() {
        return { recipientCode: 'RCP_real_passthrough' };
      }
    });

    const customer = await mockProvider.createCustomer({ email: 'demo@example.com' });
    const account = await mockProvider.createCollectionAccount({
      customerCode: customer.providerCustomerCode
    });
    const repeatedAccount = await mockProvider.createCollectionAccount({
      customerCode: customer.providerCustomerCode
    });

    assert.equal(realCustomerCalls, 0);
    assert.equal(realDvaCalls, 0);
    assert.equal(account.provider, 'MOCK');
    assert.equal(account.bankName, 'PaySplit Test Bank (MOCK)');
    assert.match(account.accountNumber, /^999\d{7}$/);
    assert.equal(account.accountNumber, repeatedAccount.accountNumber);
    assert.equal(account.nextStep, 'MOCK_ONLY_NOT_A_REAL_ACCOUNT');
    assert.deepEqual(await mockProvider.createRecipient(), { recipientCode: 'RCP_real_passthrough' });

    assert.equal(
      buildTestEnv({ NODE_ENV: 'production', MOCK_PAYSTACK_DVA: 'true' }).MOCK_PAYSTACK_DVA,
      true
    );
  });

  it('Dojah adapter sends documented BVN/NIN lookup, selfie, and liveness requests', async () => {
    const env = buildTestEnv();
    const captured = [];

    const mockFetch = async (url, init) => {
      captured.push({ url, init });
      if (url.includes('/api/v1/kyc/bvn/full?')) {
        return new Response(JSON.stringify({
          entity: { first_name: 'Bunch', last_name: 'Dillon', bvn: '2*****2222' }
        }), { status: 200 });
      }
      if (url.includes('/api/v1/kyc/nin?')) {
        return new Response(JSON.stringify({
          entity: { first_name: 'Bunch', last_name: 'Dillon', nin: '7*****6789' }
        }), { status: 200 });
      }
      if (url.endsWith('/api/v1/kyc/bvn/verify') || url.endsWith('/api/v1/kyc/nin/verify')) {
        const requestBody = JSON.parse(init.body);
        const matched = requestBody.selfie_image !== 'no-match';
        return new Response(JSON.stringify({
          entity: {
            selfie_verification: { confidence_value: 98.4, match: matched }
          }
        }), { status: 200 });
      }
      if (url.endsWith('/api/v1/ml/liveness')) {
        const isLive = JSON.parse(init.body).image !== 'not-live';
        return new Response(JSON.stringify({
          entity: { liveness: { liveness_check: isLive, liveness_probability: isLive ? 97 : 12 } }
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ message: 'Not found' }), { status: 404 });
    };

    const dojah = createDojahAdapter(env, mockFetch);
    const bvnRes = await dojah.startKyc({
      idType: KYC_ID_TYPES.BVN,
      idNumber: '22222222222',
      user: { firstName: 'Bunch', lastName: 'Dillon' }
    });
    assert.equal(bvnRes.provider, 'DOJAH');
    assert.equal(bvnRes.identityVerified, true);
    assert.equal(captured[0].url, `${env.DOJAH_BASE_URL}/api/v1/kyc/bvn/full?bvn=22222222222`);
    assert.equal(captured[0].init.headers.Authorization, env.DOJAH_SECRET_KEY);
    assert.equal(captured[0].init.headers.AppId, env.DOJAH_APP_ID);

    const ninRes = await dojah.startKyc({
      idType: KYC_ID_TYPES.NIN,
      idNumber: '70123456789',
      user: { firstName: 'Bunch', lastName: 'Dillon' }
    });
    assert.equal(ninRes.identityVerified, true);
    assert.equal(captured[1].url, `${env.DOJAH_BASE_URL}/api/v1/kyc/nin?nin=70123456789`);

    const liveRes = await dojah.submitLiveness({
      image: 'data:image/jpeg;base64,abc123',
      idType: KYC_ID_TYPES.BVN,
      idNumber: '22222222222'
    });
    assert.equal(liveRes.livenessVerified, true);
    assert.equal(liveRes.livenessScore, 97);
    assert.deepEqual(JSON.parse(captured[2].init.body), {
      bvn: '22222222222',
      selfie_image: 'abc123'
    });
    assert.deepEqual(JSON.parse(captured[3].init.body), { image: 'abc123' });

    const ninLiveness = await dojah.submitLiveness({
      image: 'data:image/jpeg;base64,abc123',
      idType: KYC_ID_TYPES.NIN,
      idNumber: '70123456789'
    });
    assert.equal(ninLiveness.livenessVerified, true);
    assert.deepEqual(JSON.parse(captured[4].init.body), {
      nin: '70123456789',
      selfie_image: 'abc123'
    });

    const failedLiveness = await dojah.submitLiveness({
      image: 'data:image/jpeg;base64,not-live',
      idType: KYC_ID_TYPES.BVN,
      idNumber: '22222222222'
    });
    assert.equal(failedLiveness.livenessVerified, false);
    assert.equal(failedLiveness.status, KYC_STATUSES.REJECTED);
    assert.equal(mapDojahStatus('Pending'), KYC_STATUSES.PENDING_REVIEW);
    assert.equal(mapDojahStatus('Completed'), KYC_STATUSES.APPROVED);
    assert.equal(mapDojahStatus('mismatch'), KYC_STATUSES.REJECTED);
  });

  it('region router selects Dojah for NG and rejects unsupported countries', () => {
    const env = buildTestEnv();
    const provider = selectKycProvider('NG', { env });
    assert.equal(provider.name, 'DOJAH');
    assert.throws(() => selectKycProvider('US', { env }), {
      statusCode: 422,
      code: 'UNSUPPORTED_KYC_REGION'
    });
  });

  it('Paystack adapter provisions test-bank DVA and verifies HMAC-SHA512 webhook signatures', async () => {
    const env = buildTestEnv();
    const calls = [];
    const mockFetch = async (url, init) => {
      calls.push({ url, body: init.body ? JSON.parse(init.body) : null });
      if (url.endsWith('/customer')) {
        return new Response(
          JSON.stringify({ status: true, data: { id: 101, customer_code: 'CUS_test_1' } }),
          { status: 200 }
        );
      }
      if (url.endsWith('/dedicated_account')) {
        return new Response(
          JSON.stringify({
            status: true,
            data: {
              id: 202,
              assigned: true,
              account_name: 'PAYSPLIT/ADA OBI',
              account_number: '9912345678',
              bank: { name: 'Test Bank', slug: 'test-bank' },
              currency: 'NGN'
            }
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    };

    const paystack = createPaystackAdapter(env, mockFetch);
    const customer = await paystack.createCustomer({
      email: 'ada@example.com',
      firstName: 'Ada',
      lastName: 'Obi',
      phone: '+2348012345678'
    });
    assert.equal(customer.providerCustomerCode, 'CUS_test_1');

    const dva = await paystack.createCollectionAccount({ customerCode: 'CUS_test_1' });
    assert.equal(calls[1].body.preferred_bank, 'test-bank');
    assert.equal(dva.status, SALARY_ACCOUNT_STATUSES.ACTIVE);
    assert.equal(dva.accountNumber, '9912345678');

    const rawBody = Buffer.from('{"event":"charge.success"}');
    const sig = crypto.createHmac('sha512', env.PAYSTACK_SECRET_KEY).update(rawBody).digest('hex');
    assert.equal(paystack.verifyWebhookSignature(rawBody, { 'x-paystack-signature': sig }), true);
    assert.equal(paystack.verifyWebhookSignature(rawBody, { 'x-paystack-signature': '00'.repeat(64) }), false);
  });

  it('encrypts BVN/NIN, enforces KYC before provisioning, and provisions idempotently', async () => {
    const env = buildTestEnv();
    const userDoc = {
      _id: 'user-1',
      firstName: 'Ada',
      lastName: 'Obi',
      email: 'ada@example.com',
      role: 'USER',
      emailVerified: true,
      country: 'NG',
      phone: '+2348012345678',
      kycStatus: KYC_STATUSES.NOT_STARTED,
      async save() {
        return this;
      }
    };
    let kycDoc = null;
    let salaryAccountDoc = null;
    const audits = [];
    const notifications = [];

    const UserModel = {
      findById() {
        const res = {
          ...userDoc,
          async save() {
            Object.assign(userDoc, this);
            return this;
          },
          lean: async () => ({ ...userDoc })
        };
        return res;
      }
    };
    const KycRecordModel = {
      findOne() {
        const makeRes = () =>
          kycDoc
            ? {
                ...kycDoc,
                async save() {
                  Object.assign(kycDoc, this);
                  return this;
                }
              }
            : null;
        return {
          select: () => Promise.resolve(makeRes()),
          lean: async () => (kycDoc ? { ...kycDoc } : null),
          then: (resolve, reject) => Promise.resolve(makeRes()).then(resolve, reject)
        };
      },
      async findOneAndUpdate(_filter, update) {
        kycDoc = { _id: 'kyc-1', ...update.$set };
        return { ...kycDoc };
      }
    };
    const SalaryAccountModel = {
      findOne() {
        const res = salaryAccountDoc ? { ...salaryAccountDoc } : null;
        return {
          lean: async () => res,
          then: (resolve, reject) => Promise.resolve(res).then(resolve, reject)
        };
      },
      async findOneAndUpdate(_filter, update) {
        salaryAccountDoc = { _id: 'sa-1', createdAt: new Date(), updatedAt: new Date(), ...update.$set };
        return salaryAccountDoc;
      }
    };

    const auditService = { record: async (entry) => audits.push(entry) };
    const notificationService = { notify: async (entry) => notifications.push(entry) };

    let provisionCalls = 0;
    const fakePaymentProvider = {
      name: 'PAYSTACK',
      async createCustomer() {
        return { providerCustomerCode: 'CUS_1' };
      },
      async createCollectionAccount() {
        provisionCalls += 1;
        return {
          provider: 'PAYSTACK',
          providerAccountId: 'dva-1',
          accountName: 'PAYSPLIT/ADA OBI',
          accountNumber: '9900112233',
          bankName: 'Test Bank',
          bankSlug: 'test-bank',
          currency: 'NGN',
          status: SALARY_ACCOUNT_STATUSES.ACTIVE
        };
      }
    };

    const kycService = createKycService({
      KycRecordModel,
      UserModel,
      auditService,
      notificationService,
      env,
      customKycAdapters: {
        NG: {
          async startKyc() {
            return {
              provider: 'DOJAH',
              identityVerified: true,
              status: KYC_STATUSES.IN_PROGRESS,
              providerRef: 'qid-ref-1',
              verifiedName: { firstName: 'Ada', lastName: 'Obi' }
            };
          },
          async submitLiveness({ idNumber }) {
            assert.equal(idNumber, '22222222222');
            return {
              provider: 'DOJAH',
              livenessVerified: true,
              status: KYC_STATUSES.APPROVED,
              livenessScore: 98
            };
          }
        }
      }
    });

    const salaryAccountService = createSalaryAccountService({
      SalaryAccountModel,
      UserModel,
      paymentProvider: fakePaymentProvider,
      auditService
    });

    // Middleware and service both block unapproved user.
    let mwErr = null;
    requireKycApproved({ user: { kycStatus: KYC_STATUSES.NOT_STARTED } }, {}, (e) => {
      mwErr = e;
    });
    assert.equal(mwErr.statusCode, 403);
    assert.equal(mwErr.code, 'KYC_NOT_APPROVED');
    await assert.rejects(() => salaryAccountService.provisionAccount('user-1'), {
      statusCode: 403,
      code: 'KYC_NOT_APPROVED'
    });

    // Submit identity: encrypted at rest, masked in output and audit log.
    const identityRes = await kycService.submitIdentity({
      userId: 'user-1',
      idType: 'BVN',
      idNumber: '22222222222'
    });
    assert.equal(identityRes.idNumberMasked, '*******2222');
    assert.equal(JSON.stringify(identityRes).includes('22222222222'), false);
    assert.equal(JSON.stringify(audits).includes('22222222222'), false);
    assert.equal(decryptSensitive(kycDoc.idNumberEncrypted, env.ENCRYPTION_KEY), '22222222222');
    assert.equal(userDoc.kycStatus, KYC_STATUSES.IN_PROGRESS);

    // Liveness completes KYC -> APPROVED and triggers notification.
    const livenessRes = await kycService.submitLiveness({
      userId: 'user-1',
      image: 'data:image/jpeg;base64,' + 'a'.repeat(40)
    });
    assert.equal(livenessRes.status, KYC_STATUSES.APPROVED);
    assert.equal(notifications.length, 1);
    assert.equal(JSON.stringify(notifications).includes('22222222222'), false);

    // Provisioning twice is idempotent and invokes provider only once.
    const first = await salaryAccountService.provisionAccount('user-1');
    const second = await salaryAccountService.provisionAccount('user-1');
    assert.equal(first.created, true);
    assert.equal(second.created, false);
    assert.equal(first.account.accountNumber, second.account.accountNumber);
    assert.equal(provisionCalls, 1);
  });

  it('maps provider 4xx/5xx responses to 502 and redacts identifiers and credentials', async () => {
    const env = buildTestEnv();
    const warnCalls = [];
    const mockLogger = {
      warn(meta, msg) {
        warnCalls.push({ meta, msg });
      }
    };
    for (const status of [403, 503]) {
      const dojah = createDojahAdapter(
        env,
        async () =>
          new Response(JSON.stringify({ code: 'PROVIDER_ERROR', message: 'Request rejected' }), { status }),
        { logger: mockLogger }
      );
      await assert.rejects(
        () =>
          dojah.startKyc({
            idType: KYC_ID_TYPES.BVN,
            idNumber: '22222222222',
            user: { firstName: 'Bunch', lastName: 'Dillon' }
          }),
        { statusCode: 502, code: 'KYC_PROVIDER_ERROR' }
      );
    }

    assert.equal(warnCalls.length, 2);
    assert.equal(warnCalls[0].meta.httpStatus, 403);
    assert.equal(warnCalls[1].meta.httpStatus, 503);
    assert.equal(warnCalls[0].meta.errorCode, 'PROVIDER_ERROR');
    assert.equal(warnCalls[0].meta.path, '/api/v1/kyc/bvn/full');
    assert.equal(JSON.stringify(warnCalls).includes('22222222222'), false);
    assert.equal(JSON.stringify(warnCalls).includes(env.DOJAH_SECRET_KEY), false);

    const mismatchAdapter = createDojahAdapter(
      env,
      async (_url, init) => {
        const requestBody = JSON.parse(init.body);
        if (requestBody.selfie_image) {
          return new Response(JSON.stringify({
            entity: { selfie_verification: { confidence_value: 10, match: false } }
          }), { status: 200 });
        }
        throw new Error('Liveness should not run after a selfie mismatch');
      },
      { logger: mockLogger }
    );
    const mismatch = await mismatchAdapter.submitLiveness({
      image: 'data:image/jpeg;base64,no-match',
      idType: KYC_ID_TYPES.BVN,
      idNumber: '22222222222'
    });
    assert.equal(mismatch.livenessVerified, false);
    assert.equal(mismatch.status, KYC_STATUSES.REJECTED);
  });
});
