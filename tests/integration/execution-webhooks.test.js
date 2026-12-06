import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import {
  KYC_STATUSES,
  SALARY_ACCOUNT_STATUSES,
  SALARY_PAYMENT_STATUSES,
  SPLIT_EXECUTION_STATUSES,
  TRANSFER_STATUSES
} from '../../config/constants.js';
import { SalaryAccount } from '../../models/SalaryAccount.js';
import { SalaryPayment } from '../../models/SalaryPayment.js';
import { SplitExecution } from '../../models/SplitExecution.js';
import { Transfer } from '../../models/Transfer.js';
import { User } from '../../models/User.js';
import { createLedgerService } from '../../services/ledger.js';
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from '../helpers/db.js';
import { startTestServer } from '../helpers/testApp.js';

describe('Integration: Concurrent webhooks, Run Now, timeout/verify, reversal, and retry (Atlas replica set)', () => {
  let serverCtx;
  const sentEmails = [];
  const initiateCallsByRef = new Map();
  let providerBehavior = {
    initiateStatus: TRANSFER_STATUSES.PROCESSING,
    verifyResponse: { found: false, uncertain: false }
  };

  function signPaystack(rawBody, secret) {
    return crypto.createHmac('sha512', secret).update(rawBody).digest('hex');
  }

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
            return { recipientCode: 'RCP_int_1' };
          },
          async initiateTransfer({ reference }) {
            initiateCallsByRef.set(reference, (initiateCallsByRef.get(reference) || 0) + 1);
            return {
              status: providerBehavior.initiateStatus,
              providerTransferCode:
                providerBehavior.initiateStatus === TRANSFER_STATUSES.UNCERTAIN ? null : 'TRF_int_1',
              reason: providerBehavior.initiateStatus === TRANSFER_STATUSES.FAILED ? 'Rejected' : null
            };
          },
          async verifyTransfer() {
            return providerBehavior.verifyResponse;
          },
          verifyWebhookSignature(rawBody, headers) {
            const expected = signPaystack(rawBody, serverCtx.env.PAYSTACK_SECRET_KEY);
            return headers['x-paystack-signature'] === expected;
          },
          parseWebhook(payload) {
            if (payload.event === 'charge.success') {
              return {
                kind: 'PAY_IN',
                eventId: `charge.success:${payload.data.id}`,
                eventType: 'charge.success',
                providerReference: payload.data.reference,
                amount: payload.data.amount,
                currency: 'NGN',
                accountNumber: payload.data.authorization?.receiver_bank_account_number,
                customerCode: payload.data.customer?.customer_code,
                metadata: payload.data.metadata || {}
              };
            }
            if (payload.event.startsWith('transfer.')) {
              return {
                kind: 'TRANSFER',
                eventId: `${payload.event}:${payload.data.id}`,
                eventType: payload.event,
                reference: payload.data.reference,
                transferCode: payload.data.transfer_code,
                status: payload.event.split('.')[1].toUpperCase(),
                amount: payload.data.amount,
                reason: payload.data.reason || null
              };
            }
            return { kind: 'IGNORED', eventId: 'ignored', eventType: payload.event };
          }
        }
      }
    });
  });

  beforeEach(async () => {
    await clearTestDatabase();
    sentEmails.length = 0;
    initiateCallsByRef.clear();
    providerBehavior = {
      initiateStatus: TRANSFER_STATUSES.PROCESSING,
      verifyResponse: { found: false, uncertain: false }
    };
  });

  after(async () => {
    await serverCtx?.close();
    await clearTestDatabase();
    await disconnectTestDatabase();
  });

  async function setupVerifiedUserWithDestinations(email = 'salary@example.com') {
    await fetch(`${serverCtx.baseUrl}/api/v1/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        firstName: 'Ada',
        lastName: 'Okafor',
        email,
        password: 'Password123',
        confirmPassword: 'Password123'
      })
    });
    const otp = sentEmails.at(-1).text.match(/\b(\d{6})\b/)[1];
    await fetch(`${serverCtx.baseUrl}/api/v1/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, otp })
    });
    const user = await User.findOneAndUpdate(
      { email },
      { $set: { kycStatus: KYC_STATUSES.APPROVED, country: 'NG', phone: '+2348012345678' } },
      { returnDocument: 'after' }
    );
    await SalaryAccount.create({
      userId: user._id,
      provider: 'PAYSTACK',
      providerCustomerCode: `CUS_${user._id}`,
      accountName: 'PAYSPLIT/ADA OKAFOR',
      accountNumber: `9900${String(user._id).slice(-6)}`,
      bankName: 'Test Bank',
      status: SALARY_ACCOUNT_STATUSES.ACTIVE
    });
    const account = await SalaryAccount.findOne({ userId: user._id }).lean();

    const loginRes = await fetch(`${serverCtx.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'Password123' })
    });
    const token = (await loginRes.json()).data.tokens.accessToken;

    const wRes = await fetch(`${serverCtx.baseUrl}/api/v1/wallets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ name: 'Savings', category: 'SAVINGS' })
    });
    const walletId = (await wRes.json()).data.id;

    const bRes = await fetch(`${serverCtx.baseUrl}/api/v1/beneficiaries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        name: 'Mum',
        category: 'FAMILY',
        bankCode: '058',
        bankName: 'GTBank',
        accountNumber: '0001234567'
      })
    });
    const beneficiaryId = (await bRes.json()).data.id;

    return { user, account, token, walletId, beneficiaryId };
  }

  async function postSignedWebhook(payload) {
    const raw = JSON.stringify(payload);
    const sig = signPaystack(Buffer.from(raw), serverCtx.env.PAYSTACK_SECRET_KEY);
    return fetch(`${serverCtx.baseUrl}/api/v1/webhooks/paystack`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-paystack-signature': sig
      },
      body: raw
    });
  }

  it('handles 5x concurrent identical pay-in webhooks -> 1 SalaryPayment, 1 execution, 1 payout call, balanced ledger', async () => {
    const { user, account, token, walletId, beneficiaryId } = await setupVerifiedUserWithDestinations();

    // Activate 200k wallet rule + 100k beneficiary rule.
    const r1 = await (
      await fetch(`${serverCtx.baseUrl}/api/v1/split-rules`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          name: 'Save 200k',
          destinationType: 'WALLET',
          destinationId: walletId,
          allocationType: 'FIXED',
          value: 20_000_000,
          priority: 1
        })
      })
    ).json();
    await fetch(`${serverCtx.baseUrl}/api/v1/split-rules/${r1.data.rule.id}/activate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });

    const r2 = await (
      await fetch(`${serverCtx.baseUrl}/api/v1/split-rules`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          name: 'Mum 100k',
          destinationType: 'BENEFICIARY',
          destinationId: beneficiaryId,
          allocationType: 'FIXED',
          value: 10_000_000,
          priority: 2
        })
      })
    ).json();
    await fetch(`${serverCtx.baseUrl}/api/v1/split-rules/${r2.data.rule.id}/activate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });

    const webhookPayload = {
      event: 'charge.success',
      data: {
        id: 1001,
        reference: 'PSK_CONCURRENT_1',
        amount: 60_000_000,
        currency: 'NGN',
        authorization: { receiver_bank_account_number: account.accountNumber },
        customer: { customer_code: account.providerCustomerCode }
      }
    };

    // Deliver 5 times concurrently.
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => postSignedWebhook(webhookPayload))
    );
    for (const res of responses) {
      assert.equal(res.status, 200);
    }

    assert.equal(await SalaryPayment.countDocuments({ userId: user._id }), 1);
    assert.equal(await SplitExecution.countDocuments({ userId: user._id }), 1);

    const transfer = await Transfer.findOne({ userId: user._id }).lean();
    assert.equal(initiateCallsByRef.get(transfer.reference), 1);

    // Transfer success webhook settles hold -> collection stays 30,000,000, wallet 20,000,000, inFlight 0.
    providerBehavior.verifyResponse = {
      found: true,
      uncertain: false,
      status: TRANSFER_STATUSES.SUCCESS,
      transferCode: 'TRF_int_1'
    };
    await postSignedWebhook({
      event: 'transfer.success',
      data: { id: 2001, reference: transfer.reference, transfer_code: 'TRF_int_1', amount: transfer.amount }
    });

    // Duplicate and out-of-order failed webhook do not regress state from SUCCESS.
    providerBehavior.verifyResponse = {
      found: true,
      uncertain: false,
      status: TRANSFER_STATUSES.FAILED,
      transferCode: 'TRF_int_1'
    };
    await postSignedWebhook({
      event: 'transfer.failed',
      data: { id: 2002, reference: transfer.reference, transfer_code: 'TRF_int_1', amount: transfer.amount }
    });

    const settledTransfer = await Transfer.findById(transfer._id).lean();
    assert.equal(settledTransfer.status, TRANSFER_STATUSES.SUCCESS);

    const ledger = createLedgerService();
    const balances = await ledger.getUserAccountBalances(user._id);
    assert.equal(balances.collectionBalance, 30_000_000);
    assert.equal(balances.totalWalletBalance, 20_000_000);
    assert.equal(balances.inFlightBalance, 0);
    assert.equal((await ledger.getGlobalTrialBalance()).balanced, true);
  });

  it('prevents concurrent Run Now double execution and handles failed transfer reversal + retry a2', async () => {
    const { user, account, token, beneficiaryId } = await setupVerifiedUserWithDestinations('runnow@example.com');

    // Pay-in arrives before any active rules -> stays RECEIVED.
    await postSignedWebhook({
      event: 'charge.success',
      data: {
        id: 3001,
        reference: 'PSK_RUNNOW_1',
        amount: 25_000_000,
        currency: 'NGN',
        authorization: { receiver_bank_account_number: account.accountNumber },
        customer: { customer_code: account.providerCustomerCode }
      }
    });
    const receivedPayment = await SalaryPayment.findOne({ userId: user._id }).lean();
    assert.equal(receivedPayment.status, SALARY_PAYMENT_STATUSES.RECEIVED);

    // Create & activate rule -> two simultaneous Run Now calls -> 1 execution.
    const rule = await (
      await fetch(`${serverCtx.baseUrl}/api/v1/split-rules`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          name: 'Mum 100k',
          destinationType: 'BENEFICIARY',
          destinationId: beneficiaryId,
          allocationType: 'FIXED',
          value: 10_000_000,
          priority: 1
        })
      })
    ).json();
    await fetch(`${serverCtx.baseUrl}/api/v1/split-rules/${rule.data.rule.id}/activate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });

    const [rn1, rn2] = await Promise.all([
      fetch(`${serverCtx.baseUrl}/api/v1/splits/run-now`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': 'runnow-a',
          Authorization: `Bearer ${token}`
        },
        body: '{}'
      }),
      fetch(`${serverCtx.baseUrl}/api/v1/splits/run-now`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': 'runnow-b',
          Authorization: `Bearer ${token}`
        },
        body: '{}'
      })
    ]);
    assert.ok([rn1.status, rn2.status].includes(200));
    assert.equal(await SplitExecution.countDocuments({ userId: user._id }), 1);

    // Simulate failed transfer webhook -> reverses hold and restores full 25,000,000 collection balance.
    const tr1 = await Transfer.findOne({ userId: user._id }).lean();
    providerBehavior.verifyResponse = {
      found: true,
      uncertain: false,
      status: TRANSFER_STATUSES.FAILED,
      reason: 'Bank timeout'
    };
    await postSignedWebhook({
      event: 'transfer.failed',
      data: { id: 4001, reference: tr1.reference, reason: 'Bank timeout', amount: tr1.amount }
    });

    const ledger = createLedgerService();
    const afterFailBalances = await ledger.getUserAccountBalances(user._id);
    assert.equal(afterFailBalances.collectionBalance, 25_000_000);
    assert.equal(afterFailBalances.inFlightBalance, 0);

    // Retry item -> creates attempt a2 and succeeds!
    providerBehavior.initiateStatus = TRANSFER_STATUSES.SUCCESS;
    providerBehavior.verifyResponse = { found: false, uncertain: false };
    const retryRes = await fetch(`${serverCtx.baseUrl}/api/v1/splits/items/${tr1.executionItemId}/retry`, {
      method: 'POST',
      headers: {
        'Idempotency-Key': 'retry-1',
        Authorization: `Bearer ${token}`
      }
    });
    assert.equal(retryRes.status, 200);
    const retryBody = await retryRes.json();
    assert.equal(retryBody.data.attempt, 2);
    assert.equal(retryBody.data.status, TRANSFER_STATUSES.SUCCESS);

    const exec = await SplitExecution.findOne({ userId: user._id }).lean();
    assert.equal(exec.status, SPLIT_EXECUTION_STATUSES.SUCCESSFUL);
    assert.equal((await ledger.getGlobalTrialBalance()).balanced, true);
  });
});
