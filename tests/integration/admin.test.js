import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import bcrypt from 'bcrypt';
import {
  KYC_STATUSES,
  ROLES,
  SALARY_ACCOUNT_STATUSES,
  SALARY_PAYMENT_SOURCES
} from '../../config/constants.js';
import { AdminPayinRun } from '../../models/AdminPayinRun.js';
import { AuditLog } from '../../models/AuditLog.js';
import { SalaryAccount } from '../../models/SalaryAccount.js';
import { SalaryPayment } from '../../models/SalaryPayment.js';
import { User } from '../../models/User.js';
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from '../helpers/db.js';
import { startTestServer } from '../helpers/testApp.js';

describe('Integration: Admin endpoints, eligibility enforcement, and webhook-driven ADMIN_TEST pay-in', () => {
  let serverCtx;
  const sentEmails = [];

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
        paymentProvider: {
          name: 'PAYSTACK',
          async initializeTestPayin({ reference }) {
            return {
              reference,
              authorizationUrl: `https://checkout.paystack.com/${reference}`
            };
          },
          verifyWebhookSignature(rawBody, headers) {
            const expected = crypto
              .createHmac('sha512', serverCtx.env.PAYSTACK_SECRET_KEY)
              .update(rawBody)
              .digest('hex');
            return headers['x-paystack-signature'] === expected;
          },
          parseWebhook(payload) {
            return {
              kind: 'PAY_IN',
              eventId: `charge.success:${payload.data.id}`,
              eventType: 'charge.success',
              providerReference: payload.data.reference,
              amount: payload.data.amount,
              currency: 'NGN',
              accountNumber: payload.data.metadata?.receiverAccountNumber,
              metadata: payload.data.metadata || {}
            };
          }
        }
      }
    });
  });

  beforeEach(async () => {
    await clearTestDatabase();
    sentEmails.length = 0;
  });

  after(async () => {
    await serverCtx?.close();
    await clearTestDatabase();
    await disconnectTestDatabase();
  });

  it('rejects ineligible pay-in targets, processes ADMIN_TEST via signed webhook, and audits all admin actions', async () => {
    const adminPassHash = await bcrypt.hash('AdminPassword123', 12);
    await User.create({
      firstName: 'Sys',
      lastName: 'Admin',
      email: 'admin@paysplit.local',
      passwordHash: adminPassHash,
      role: ROLES.ADMIN,
      emailVerified: true
    });

    const adminToken = (
      await (
        await fetch(`${serverCtx.baseUrl}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'admin@paysplit.local', password: 'AdminPassword123' })
        })
      ).json()
    ).data.tokens.accessToken;

    const userPassHash = await bcrypt.hash('Password123', 12);
    const unverifiedUser = await User.create({
      firstName: 'Pending',
      lastName: 'User',
      email: 'pending@example.com',
      passwordHash: userPassHash,
      role: ROLES.USER,
      emailVerified: true,
      kycStatus: KYC_STATUSES.NOT_STARTED
    });

    const eligibleUser = await User.create({
      firstName: 'Verified',
      lastName: 'User',
      email: 'verified@example.com',
      passwordHash: userPassHash,
      role: ROLES.USER,
      emailVerified: true,
      kycStatus: KYC_STATUSES.APPROVED,
      country: 'NG',
      phone: '+2348012345678'
    });

    const salaryAccount = await SalaryAccount.create({
      userId: eligibleUser._id,
      provider: 'PAYSTACK',
      providerCustomerCode: 'CUS_adm_1',
      accountName: 'PAYSPLIT/VERIFIED USER',
      accountNumber: '9944556677',
      bankName: 'Test Bank',
      status: SALARY_ACCOUNT_STATUSES.ACTIVE
    });

    // Ineligible user rejected with 422.
    const badPayin = await fetch(`${serverCtx.baseUrl}/api/v1/admin/payins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ userId: String(unverifiedUser._id), amount: 25_000_000 })
    });
    assert.equal(badPayin.status, 422);

    // Eligible user initiates PENDING pay-in run.
    const okPayin = await fetch(`${serverCtx.baseUrl}/api/v1/admin/payins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ userId: String(eligibleUser._id), amount: 25_000_000 })
    });
    assert.equal(okPayin.status, 201);
    const runData = (await okPayin.json()).data;
    assert.equal(runData.status, 'PENDING');

    // Simulate Paystack delivering signed charge.success webhook.
    const rawWebhook = JSON.stringify({
      event: 'charge.success',
      data: {
        id: 8001,
        reference: runData.providerReference,
        amount: 25_000_000,
        currency: 'NGN',
        metadata: {
          source: SALARY_PAYMENT_SOURCES.ADMIN_TEST,
          adminPayinRunId: runData.id,
          salaryAccountId: String(salaryAccount._id),
          receiverAccountNumber: salaryAccount.accountNumber
        }
      }
    });
    const sig = crypto
      .createHmac('sha512', serverCtx.env.PAYSTACK_SECRET_KEY)
      .update(Buffer.from(rawWebhook))
      .digest('hex');

    const whRes = await fetch(`${serverCtx.baseUrl}/api/v1/webhooks/paystack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-paystack-signature': sig },
      body: rawWebhook
    });
    assert.equal(whRes.status, 200);

    const payment = await SalaryPayment.findOne({ providerReference: runData.providerReference }).lean();
    assert.equal(payment.source, SALARY_PAYMENT_SOURCES.ADMIN_TEST);

    const updatedRun = await AdminPayinRun.findById(runData.id).lean();
    assert.equal(updatedRun.status, 'PROCESSED');
    assert.equal(String(updatedRun.salaryPaymentId), String(payment._id));

    const audits = await AuditLog.find({ role: ROLES.ADMIN }).lean();
    assert.ok(audits.some((a) => a.action === 'ADMIN_PAYIN_INITIATED'));
  });
});
