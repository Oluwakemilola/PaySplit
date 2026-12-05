import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { KYC_STATUSES, SALARY_ACCOUNT_STATUSES } from '../../config/constants.js';
import { AuditLog } from '../../models/AuditLog.js';
import { KycRecord } from '../../models/KycRecord.js';
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from '../helpers/db.js';
import { startTestServer } from '../helpers/testApp.js';

describe('Integration: KYC flow, eligibility gating, and idempotent SalaryAccount provisioning', () => {
  let serverCtx;
  const sentEmails = [];
  let dvaCreateCalls = 0;

  before(async () => {
    await connectTestDatabase();
    serverCtx = await startTestServer({
      providers: {
        emailProvider: {
          async send(msg) {
            sentEmails.push(msg);
            return { messageId: `msg-${sentEmails.length}` };
          }
        },
        customKycAdapters: {
          NG: {
            name: 'QOREID',
            async startKyc() {
              return {
                provider: 'QOREID',
                identityVerified: true,
                status: KYC_STATUSES.IN_PROGRESS,
                providerRef: 'qid-int-1',
                verifiedName: { firstName: 'Ngozi', lastName: 'Eze' }
              };
            },
            async submitLiveness() {
              return {
                provider: 'QOREID',
                livenessVerified: true,
                status: KYC_STATUSES.APPROVED,
                livenessScore: 97,
                providerRef: 'qid-int-1'
              };
            },
            verifyWebhookSignature: () => true,
            parseWebhook: () => ({})
          }
        },
        paymentProvider: {
          name: 'PAYSTACK',
          async createCustomer() {
            return { providerCustomerCode: 'CUS_int_1' };
          },
          async createCollectionAccount() {
            dvaCreateCalls += 1;
            return {
              provider: 'PAYSTACK',
              providerAccountId: 'dva-int-1',
              accountName: 'PAYSPLIT/NGOZI EZE',
              accountNumber: '9988776655',
              bankName: 'Test Bank',
              bankSlug: 'test-bank',
              currency: 'NGN',
              status: SALARY_ACCOUNT_STATUSES.ACTIVE
            };
          }
        }
      }
    });
  });

  beforeEach(async () => {
    await clearTestDatabase();
    sentEmails.length = 0;
    dvaCreateCalls = 0;
  });

  after(async () => {
    await serverCtx?.close();
    await clearTestDatabase();
    await disconnectTestDatabase();
  });

  it('blocks unverified users from salary account provisioning and allows idempotent provisioning after KYC', async () => {
    await fetch(`${serverCtx.baseUrl}/api/v1/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        firstName: 'Ngozi',
        lastName: 'Eze',
        email: 'ngozi@example.com',
        password: 'Password123',
        confirmPassword: 'Password123'
      })
    });
    const otp = sentEmails[0].text.match(/\b(\d{6})\b/)[1];
    await fetch(`${serverCtx.baseUrl}/api/v1/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ngozi@example.com', otp })
    });

    const loginRes = await fetch(`${serverCtx.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ngozi@example.com', password: 'Password123' })
    });
    const token = (await loginRes.json()).data.tokens.accessToken;

    await fetch(`${serverCtx.baseUrl}/api/v1/me`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ country: 'NG', phone: '+2348098765432' })
    });

    // Provisioning before KYC is blocked with 403.
    const blockedRes = await fetch(`${serverCtx.baseUrl}/api/v1/salary-account`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(blockedRes.status, 403);
    assert.equal((await blockedRes.json()).error.code, 'KYC_NOT_APPROVED');

    // Submit identity + liveness.
    const idRes = await fetch(`${serverCtx.baseUrl}/api/v1/kyc/identity`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ idType: 'BVN', idNumber: '22222222222' })
    });
    assert.equal(idRes.status, 200);
    assert.equal((await idRes.json()).data.idNumberMasked, '*******2222');

    const liveRes = await fetch(`${serverCtx.baseUrl}/api/v1/kyc/liveness`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ image: 'data:image/jpeg;base64,' + 'A'.repeat(64) })
    });
    assert.equal(liveRes.status, 200);
    assert.equal((await liveRes.json()).data.status, KYC_STATUSES.APPROVED);

    // Provision twice -> same account, 1 provider call.
    const prov1 = await fetch(`${serverCtx.baseUrl}/api/v1/salary-account`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(prov1.status, 201);

    const prov2 = await fetch(`${serverCtx.baseUrl}/api/v1/salary-account`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(prov2.status, 200);
    assert.equal((await prov1.json()).data.accountNumber, (await prov2.json()).data.accountNumber);
    assert.equal(dvaCreateCalls, 1);

    const meRes = await fetch(`${serverCtx.baseUrl}/api/v1/me`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const meBody = await meRes.json();
    assert.equal(meBody.data.eligibility.canTransact, true);
    assert.equal(meBody.data.onboarding.salaryAccountProvisioned, true);

    // Confirm raw BVN is encrypted in DB and absent from AuditLog.
    const kycDb = await KycRecord.findOne({}).select('+idNumberEncrypted').lean();
    assert.notEqual(kycDb.idNumberEncrypted, '22222222222');
    const audits = await AuditLog.find({}).lean();
    assert.equal(JSON.stringify(audits).includes('22222222222'), false);
  });
});
