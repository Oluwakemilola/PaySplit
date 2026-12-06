import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import { KYC_ID_TYPES, KYC_STATUSES, SALARY_ACCOUNT_STATUSES } from '../../config/constants.js';
import { requireKycApproved } from '../../middlewares/requireKycApproved.js';
import { createQoreidAdapter, mapQoreidStatus } from '../../providers/kyc/qoreid.adapter.js';
import { selectKycProvider } from '../../providers/kyc/index.js';
import { createPaystackAdapter } from '../../providers/payment/paystack.adapter.js';
import { createKycService } from '../../services/kyc.js';
import { createSalaryAccountService } from '../../services/salaryAccount.js';
import { decryptSensitive } from '../../utils/crypto.js';
import { buildTestEnv } from '../helpers/testApp.js';

describe('Phase 3: KYC, QoreID/Paystack adapters, eligibility, and SalaryAccount', () => {
  it('QoreID adapter exchanges token, sends Bearer auth, maps BVN/NIN/face-verification and webhooks', async () => {
    const env = buildTestEnv();
    const captured = [];

    const mockFetch = async (url, init) => {
      captured.push({ url, init });
      if (url.endsWith('/token')) {
        return new Response(
          JSON.stringify({ accessToken: 'qoreid_bearer_tok', expiresIn: 3600 }),
          { status: 200 }
        );
      }
      if (url.includes('/v1/ng/identities/bvn-basic/')) {
        return new Response(
          JSON.stringify({
            id: 1781,
            status: { state: 'complete', status: 'verified' },
            summary: { bvn_check: { status: 'EXACT_MATCH' } },
            bvn: { firstname: 'Bunch', lastname: 'Dillon' }
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/v1/ng/identities/face-verification/bvn')) {
        return new Response(
          JSON.stringify({
            id: 1782,
            status: { state: 'complete', status: 'verified' },
            verification: { status: 'EXACT_MATCH', confidenceScore: 98.4, match: true }
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ message: 'Not found' }), { status: 404 });
    };

    const qoreid = createQoreidAdapter(env, mockFetch);
    const bvnRes = await qoreid.startKyc({
      idType: KYC_ID_TYPES.BVN,
      idNumber: '95888168924',
      user: { firstName: 'Bunch', lastName: 'Dillon' }
    });
    assert.equal(bvnRes.provider, 'QOREID');
    assert.equal(bvnRes.identityVerified, true);
    assert.equal(captured[0].url, `${env.QOREID_BASE_URL}/token`);
    assert.equal(captured[1].init.headers.Authorization, 'Bearer qoreid_bearer_tok');

    const liveRes = await qoreid.submitLiveness({
      image: 'data:image/jpeg;base64,abc123',
      idType: KYC_ID_TYPES.BVN,
      idNumber: '95888168924'
    });
    assert.equal(liveRes.livenessVerified, true);
    assert.equal(liveRes.livenessScore, 98.4);
    assert.equal(JSON.parse(captured[2].init.body).photoBase64, 'abc123');
    // Cached token is reused on subsequent calls without hitting /token again.
    assert.equal(captured.filter((c) => c.url.endsWith('/token')).length, 1);

    const rawBody = Buffer.from(
      JSON.stringify({ id: '1782', status: { state: 'complete', status: 'verified' } })
    );
    const sig = crypto.createHmac('sha512', env.QOREID_SECRET).update(rawBody).digest('hex');
    assert.equal(qoreid.verifyWebhookSignature(rawBody, { 'x-verifyme-signature': sig }), true);
    assert.equal(qoreid.verifyWebhookSignature(rawBody, { 'x-verifyme-signature': '00'.repeat(64) }), false);
    assert.equal(mapQoreidStatus('pending'), KYC_STATUSES.PENDING_REVIEW);
    assert.equal(mapQoreidStatus('rejected'), KYC_STATUSES.REJECTED);
  });

  it('region router selects QoreID for NG and rejects unsupported countries', () => {
    const env = buildTestEnv();
    const provider = selectKycProvider('NG', { env });
    assert.equal(provider.name, 'QOREID');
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
              provider: 'QOREID',
              identityVerified: true,
              status: KYC_STATUSES.IN_PROGRESS,
              providerRef: 'qid-ref-1',
              verifiedName: { firstName: 'Ada', lastName: 'Obi' }
            };
          },
          async submitLiveness({ idNumber }) {
            assert.equal(idNumber, '22222222222');
            return {
              provider: 'QOREID',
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

  it('logs redacted HTTP status and error code without secrets or full ID numbers on failed QoreID calls', async () => {
    const env = buildTestEnv();
    const warnCalls = [];
    const mockLogger = {
      warn(meta, msg) {
        warnCalls.push({ meta, msg });
      }
    };
    const mockFetch = async (url) => {
      if (url.endsWith('/token')) {
        return new Response(JSON.stringify({ accessToken: 'tok_secret', expiresIn: 3600 }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ statusCode: 403, code: 'PRODUCT_NOT_SUBSCRIBED', message: 'Forbidden product' }),
        { status: 403 }
      );
    };

    const qoreid = createQoreidAdapter(env, mockFetch, { logger: mockLogger });
    const res = await qoreid.startKyc({
      idType: KYC_ID_TYPES.BVN,
      idNumber: '95888168924',
      user: { firstName: 'Bunch', lastName: 'Dillon' }
    });

    assert.equal(res.identityVerified, false);
    assert.equal(warnCalls.length, 1);
    assert.equal(warnCalls[0].meta.httpStatus, 403);
    assert.equal(warnCalls[0].meta.errorCode, 'PRODUCT_NOT_SUBSCRIBED');
    assert.equal(warnCalls[0].meta.path, '/v1/ng/identities/bvn-basic/*******8924');
    assert.equal(JSON.stringify(warnCalls).includes('95888168924'), false);
    assert.equal(JSON.stringify(warnCalls).includes('tok_secret'), false);
  });
});
