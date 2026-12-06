import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import mongoose from 'mongoose';
import { KYC_STATUSES } from '../../config/constants.js';
import { User } from '../../models/User.js';
import { createLedgerService } from '../../services/ledger.js';
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from '../helpers/db.js';
import { startTestServer } from '../helpers/testApp.js';

describe('Integration: Ledger sessions and ledger-derived GET /wallets/:id balances', () => {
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

  it('derives GET /wallets/:id balances from ledger entries inside a MongoDB transaction', async () => {
    await fetch(`${serverCtx.baseUrl}/api/v1/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        firstName: 'Ledger',
        lastName: 'Tester',
        email: 'ledger@example.com',
        password: 'Password123',
        confirmPassword: 'Password123'
      })
    });
    const otp = sentEmails[0].text.match(/\b(\d{6})\b/)[1];
    await fetch(`${serverCtx.baseUrl}/api/v1/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ledger@example.com', otp })
    });
    await User.updateOne({ email: 'ledger@example.com' }, { $set: { kycStatus: KYC_STATUSES.APPROVED } });
    const loginRes = await fetch(`${serverCtx.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ledger@example.com', password: 'Password123' })
    });
    const token = (await loginRes.json()).data.tokens.accessToken;

    const walletRes = await fetch(`${serverCtx.baseUrl}/api/v1/wallets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ name: 'Rent Vault', category: 'RENT', targetAmount: 40_000_000 })
    });
    const walletId = (await walletRes.json()).data.id;
    const user = await User.findOne({ email: 'ledger@example.com' }).lean();

    const ledger = createLedgerService();
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        await ledger.postPayIn(
          { userId: user._id, salaryPaymentId: new mongoose.Types.ObjectId(), amount: 60_000_000 },
          session
        );
        await ledger.postWalletAllocation(
          {
            userId: user._id,
            walletId: new mongoose.Types.ObjectId(walletId),
            salaryPaymentId: new mongoose.Types.ObjectId(),
            executionId: new mongoose.Types.ObjectId(),
            executionItemId: new mongoose.Types.ObjectId(),
            amount: 20_000_000
          },
          session
        );
        const txBalances = await ledger.getUserAccountBalances(user._id, session);
        assert.equal(txBalances.collectionBalance, 40_000_000);
        assert.equal(txBalances.totalWalletBalance, 20_000_000);
      });
    } finally {
      await session.endSession();
    }

    const detailRes = await fetch(`${serverCtx.baseUrl}/api/v1/wallets/${walletId}`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(detailRes.status, 200);
    const detail = (await detailRes.json()).data;
    assert.equal(detail.availableBalance, 20_000_000);
    assert.equal(detail.totalAllocated, 20_000_000);
    assert.equal(detail.targetProgress.percentage, 50);

    const trial = await ledger.getGlobalTrialBalance();
    assert.equal(trial.balanced, true);
  });
});
