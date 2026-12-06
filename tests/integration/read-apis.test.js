import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import { KYC_STATUSES, SALARY_ACCOUNT_STATUSES } from '../../config/constants.js';
import { SalaryAccount } from '../../models/SalaryAccount.js';
import { User } from '../../models/User.js';
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from '../helpers/db.js';
import { startTestServer } from '../helpers/testApp.js';

describe('Integration: Read APIs (transactions, receipts, CSV statement, dashboard, analytics, notifications, export)', () => {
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
          async listBanks() {
            return [{ name: 'GTBank', code: '058' }];
          },
          async resolveAccount({ accountNumber, bankCode }) {
            return { accountNumber, accountName: 'MAMA ADA', bankCode };
          },
          async createRecipient() {
            return { recipientCode: 'RCP_read_1' };
          },
          async initiateTransfer() {
            return { status: 'SUCCESS', providerTransferCode: 'TRF_read_1' };
          },
          async verifyTransfer() {
            return { found: false, uncertain: false };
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
              accountNumber: payload.data.authorization?.receiver_bank_account_number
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

  it('serves consistent dashboard numbers, reconciled CSV statements, receipts, notifications, and data export', async () => {
    await fetch(`${serverCtx.baseUrl}/api/v1/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        firstName: 'Seyi',
        lastName: 'Ade',
        email: 'seyi@example.com',
        password: 'Password123',
        confirmPassword: 'Password123'
      })
    });
    const otp = sentEmails[0].text.match(/\b(\d{6})\b/)[1];
    await fetch(`${serverCtx.baseUrl}/api/v1/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'seyi@example.com', otp })
    });

    const user = await User.findOneAndUpdate(
      { email: 'seyi@example.com' },
      { $set: { kycStatus: KYC_STATUSES.APPROVED, country: 'NG', phone: '+2348011112222', expectedPayday: 25 } },
      { returnDocument: 'after' }
    );
    await SalaryAccount.create({
      userId: user._id,
      provider: 'PAYSTACK',
      providerCustomerCode: 'CUS_read_1',
      accountName: 'PAYSPLIT/SEYI ADE',
      accountNumber: '9911223344',
      bankName: 'Test Bank',
      status: SALARY_ACCOUNT_STATUSES.ACTIVE
    });

    const token = (
      await (
        await fetch(`${serverCtx.baseUrl}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'seyi@example.com', password: 'Password123' })
        })
      ).json()
    ).data.tokens.accessToken;

    const walletId = (
      await (
        await fetch(`${serverCtx.baseUrl}/api/v1/wallets`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ name: 'Rent', category: 'RENT' })
        })
      ).json()
    ).data.id;

    const ruleId = (
      await (
        await fetch(`${serverCtx.baseUrl}/api/v1/split-rules`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            name: 'Save 150k',
            destinationType: 'WALLET',
            destinationId: walletId,
            allocationType: 'FIXED',
            value: 15_000_000,
            priority: 1
          })
        })
      ).json()
    ).data.rule.id;
    await fetch(`${serverCtx.baseUrl}/api/v1/split-rules/${ruleId}/activate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });

    const payinPayload = JSON.stringify({
      event: 'charge.success',
      data: {
        id: 7001,
        reference: 'PSK_READ_1',
        amount: 40_000_000,
        currency: 'NGN',
        authorization: { receiver_bank_account_number: '9911223344' }
      }
    });
    const sig = crypto
      .createHmac('sha512', serverCtx.env.PAYSTACK_SECRET_KEY)
      .update(Buffer.from(payinPayload))
      .digest('hex');

    await fetch(`${serverCtx.baseUrl}/api/v1/webhooks/paystack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-paystack-signature': sig },
      body: payinPayload
    });

    // Dashboard checks.
    const dash = (
      await (
        await fetch(`${serverCtx.baseUrl}/api/v1/dashboard`, {
          headers: { Authorization: `Bearer ${token}` }
        })
      ).json()
    ).data;
    assert.equal(dash.periodSummary.salaryReceived, 40_000_000);
    assert.equal(dash.periodSummary.totalAllocated, 15_000_000);
    assert.equal(dash.balances.totalWalletBalance, 15_000_000);
    assert.equal(dash.balances.collectionBalance, 25_000_000);

    // Transactions & receipt.
    const txs = (
      await (
        await fetch(`${serverCtx.baseUrl}/api/v1/transactions`, {
          headers: { Authorization: `Bearer ${token}` }
        })
      ).json()
    ).data;
    assert.equal(txs.length, 2);
    const receiptRes = await fetch(`${serverCtx.baseUrl}/api/v1/transactions/${txs[0].id}/receipt`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(receiptRes.status, 200);

    // CSV Statement.
    const from = new Date(Date.now() - 86_400_000).toISOString();
    const to = new Date(Date.now() + 86_400_000).toISOString();
    const stmtRes = await fetch(`${serverCtx.baseUrl}/api/v1/statements?from=${from}&to=${to}&format=csv`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(stmtRes.status, 200);
    const csv = await stmtRes.text();
    assert.match(csv, /SALARY_RECEIVED,40000000/);
    assert.match(csv, /WALLET_ALLOCATIONS,15000000/);
    assert.match(csv, /NET_COLLECTION_CHANGE,25000000/);

    // Notifications & read-all.
    const notifList = await (
      await fetch(`${serverCtx.baseUrl}/api/v1/notifications`, {
        headers: { Authorization: `Bearer ${token}` }
      })
    ).json();
    assert.ok(notifList.data.length >= 2);
    assert.equal((await fetch(`${serverCtx.baseUrl}/api/v1/notifications/read-all`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    })).status, 200);

    // Export.
    const exportRes = await fetch(`${serverCtx.baseUrl}/api/v1/me/export`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(exportRes.status, 200);
  });
});
