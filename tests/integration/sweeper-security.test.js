import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import bcrypt from 'bcrypt';
import mongoose from 'mongoose';
import {
  ALLOCATION_TYPES,
  DESTINATION_TYPES,
  EXECUTION_ITEM_STATUSES,
  KYC_STATUSES,
  ROLES,
  SALARY_ACCOUNT_STATUSES,
  SALARY_PAYMENT_STATUSES,
  SPLIT_EXECUTION_STATUSES,
  SPLIT_TRIGGER_TYPES,
  TRANSFER_STATUSES
} from '../../config/constants.js';
import { Beneficiary } from '../../models/Beneficiary.js';
import { ExecutionItem } from '../../models/ExecutionItem.js';
import { ReconciliationIssue } from '../../models/ReconciliationIssue.js';
import { SalaryAccount } from '../../models/SalaryAccount.js';
import { SalaryPayment } from '../../models/SalaryPayment.js';
import { SplitExecution } from '../../models/SplitExecution.js';
import { SplitRule } from '../../models/SplitRule.js';
import { Transfer } from '../../models/Transfer.js';
import { User } from '../../models/User.js';
import { createLedgerService } from '../../services/ledger.js';
import { encryptSensitive } from '../../utils/crypto.js';
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from '../helpers/db.js';
import { startTestServer } from '../helpers/testApp.js';

describe('Integration: Crash recovery via sweeper, concurrency lock, reconciliation, and wallet-to-salary move', () => {
  let serverCtx;
  let payoutCalls = 0;

  before(async () => {
    await connectTestDatabase();
    serverCtx = await startTestServer({
      providers: {
        emailProvider: {
          async send() {
            return { messageId: 'msg-1' };
          }
        },
        paymentProvider: {
          name: 'PAYSTACK',
          async createRecipient() {
            return { recipientCode: 'RCP_sweep_1' };
          },
          async initiateTransfer() {
            payoutCalls += 1;
            return { status: TRANSFER_STATUSES.SUCCESS, providerTransferCode: 'TRF_sweep_1' };
          },
          async verifyTransfer() {
            return { found: false, uncertain: false };
          }
        }
      }
    });
  });

  beforeEach(async () => {
    await clearTestDatabase();
    payoutCalls = 0;
  });

  after(async () => {
    await serverCtx?.close();
    await clearTestDatabase();
    await disconnectTestDatabase();
  });

  it('recovers crashed Transaction A transfer with exactly 1 payout, detects corruption, and executes wallet-to-salary move', async () => {
    const passHash = await bcrypt.hash('Password123', 12);
    const admin = await User.create({
      firstName: 'Admin',
      lastName: 'User',
      email: 'admin@paysplit.local',
      passwordHash: passHash,
      role: ROLES.ADMIN,
      emailVerified: true
    });
    const user = await User.create({
      firstName: 'Crash',
      lastName: 'Tester',
      email: 'crash@example.com',
      passwordHash: passHash,
      role: ROLES.USER,
      emailVerified: true,
      kycStatus: KYC_STATUSES.APPROVED,
      country: 'NG',
      phone: '+2348012345678'
    });
    const salaryAccount = await SalaryAccount.create({
      userId: user._id,
      provider: 'PAYSTACK',
      providerCustomerCode: 'CUS_sweep_1',
      accountName: 'PAYSPLIT/CRASH TESTER',
      accountNumber: '9977665544',
      bankName: 'Test Bank',
      status: SALARY_ACCOUNT_STATUSES.ACTIVE
    });
    const beneficiary = await Beneficiary.create({
      userId: user._id,
      name: 'Mother',
      category: 'FAMILY',
      bankCode: '058',
      bankName: 'GTBank',
      accountNumberEncrypted: encryptSensitive('0001234567', serverCtx.env.ENCRYPTION_KEY),
      accountNumberMasked: '******4567',
      accountName: 'MAMA TEST'
    });
    const rule = await SplitRule.create({
      userId: user._id,
      name: 'Mum 100k',
      destinationType: DESTINATION_TYPES.BENEFICIARY,
      destinationId: beneficiary._id,
      allocationType: ALLOCATION_TYPES.FIXED,
      value: 10_000_000,
      priority: 1,
      status: 'ACTIVE'
    });

    // Simulate process crash right after Transaction A committed (before dispatchTransfer ran).
    const ledger = createLedgerService();
    const paymentId = new mongoose.Types.ObjectId();
    const executionId = new mongoose.Types.ObjectId();
    const itemId = new mongoose.Types.ObjectId();
    const transferId = new mongoose.Types.ObjectId();
    const transferRef = `${String(itemId).toLowerCase()}-a1`;

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        await SalaryPayment.create(
          [
            {
              _id: paymentId,
              userId: user._id,
              salaryAccountId: salaryAccount._id,
              providerReference: 'PSK_CRASH_1',
              amount: 20_000_000,
              status: SALARY_PAYMENT_STATUSES.PROCESSED,
              processedAt: new Date()
            }
          ],
          { session }
        );
        await ledger.postPayIn({ userId: user._id, salaryPaymentId: paymentId, amount: 20_000_000 }, session);
        await SplitExecution.create(
          [
            {
              _id: executionId,
              userId: user._id,
              salaryPaymentId: paymentId,
              trigger: SPLIT_TRIGGER_TYPES.AUTO,
              salaryAmount: 20_000_000,
              totalAllocated: 10_000_000,
              totalWalletAllocated: 0,
              totalBeneficiaryAllocated: 10_000_000,
              remainder: 10_000_000,
              status: SPLIT_EXECUTION_STATUSES.PENDING
            }
          ],
          { session }
        );
        await ExecutionItem.create(
          [
            {
              _id: itemId,
              executionId,
              userId: user._id,
              ruleId: rule._id,
              ruleName: rule.name,
              destinationType: DESTINATION_TYPES.BENEFICIARY,
              destinationId: beneficiary._id,
              destinationName: beneficiary.name,
              allocationType: ALLOCATION_TYPES.FIXED,
              value: 10_000_000,
              priority: 1,
              requested: 10_000_000,
              allocated: 10_000_000,
              availableAtEvaluation: 20_000_000,
              status: EXECUTION_ITEM_STATUSES.PENDING
            }
          ],
          { session }
        );
        await Transfer.create(
          [
            {
              _id: transferId,
              userId: user._id,
              salaryPaymentId: paymentId,
              executionId,
              executionItemId: itemId,
              beneficiaryId: beneficiary._id,
              attempt: 1,
              reference: transferRef,
              amount: 10_000_000,
              status: TRANSFER_STATUSES.PENDING
            }
          ],
          { session }
        );
        await ledger.postPayoutHold(
          {
            userId: user._id,
            beneficiaryId: beneficiary._id,
            salaryPaymentId: paymentId,
            executionId,
            executionItemId: itemId,
            transferId,
            amount: 10_000_000
          },
          session
        );
      });
    } finally {
      await session.endSession();
    }

    // Run two concurrent sweeper invocations -> exactly 1 payout occurs.
    const [s1, s2] = await Promise.all([
      fetch(`${serverCtx.baseUrl}/api/v1/internal/jobs/sweep`, {
        method: 'POST',
        headers: { 'x-jobs-secret': serverCtx.env.JOBS_SECRET }
      }),
      fetch(`${serverCtx.baseUrl}/api/v1/internal/jobs/sweep`, {
        method: 'POST',
        headers: { 'x-jobs-secret': serverCtx.env.JOBS_SECRET }
      })
    ]);
    assert.equal(s1.status, 200);
    assert.equal(s2.status, 200);
    assert.equal(payoutCalls, 1);

    const recoveredTransfer = await Transfer.findById(transferId).lean();
    assert.equal(recoveredTransfer.status, TRANSFER_STATUSES.SUCCESS);

    // Deliberately corrupt a payment record without an execution -> reconciliation detects it.
    await SalaryPayment.create({
      userId: user._id,
      salaryAccountId: salaryAccount._id,
      providerReference: 'PSK_CORRUPT_1',
      amount: 5_000_000,
      status: SALARY_PAYMENT_STATUSES.PROCESSED,
      processedAt: new Date()
    });
    await fetch(`${serverCtx.baseUrl}/api/v1/internal/jobs/sweep`, {
      method: 'POST',
      headers: { 'x-jobs-secret': serverCtx.env.JOBS_SECRET }
    });

    const adminToken = (
      await (
        await fetch(`${serverCtx.baseUrl}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'admin@paysplit.local', password: 'Password123' })
        })
      ).json()
    ).data.tokens.accessToken;

    const reconRes = await fetch(`${serverCtx.baseUrl}/api/v1/admin/reconciliation`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(reconRes.status, 200);
    const reconBody = await reconRes.json();
    assert.ok(reconBody.data.some((i) => i.type === 'PAYMENT_ALLOCATION_MISMATCH'));
    assert.ok((await ReconciliationIssue.countDocuments({ status: 'OPEN' })) >= 1);

    // Wallet-to-salary move test.
    const userToken = (
      await (
        await fetch(`${serverCtx.baseUrl}/api/v1/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'crash@example.com', password: 'Password123' })
        })
      ).json()
    ).data.tokens.accessToken;

    const walletRes = await fetch(`${serverCtx.baseUrl}/api/v1/wallets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({ name: 'Reserve', category: 'SAVINGS' })
    });
    const walletId = (await walletRes.json()).data.id;
    await ledger.postWalletAllocation({
      userId: user._id,
      walletId: new mongoose.Types.ObjectId(walletId),
      salaryPaymentId: paymentId,
      executionId,
      executionItemId: new mongoose.Types.ObjectId(),
      amount: 4_000_000
    });

    const moveRes = await fetch(`${serverCtx.baseUrl}/api/v1/wallets/${walletId}/move-to-salary`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'w2s-move-1',
        Authorization: `Bearer ${userToken}`
      },
      body: JSON.stringify({ amount: 1_500_000 })
    });
    assert.equal(moveRes.status, 200);
    const moveBody = await moveRes.json();
    assert.equal(moveBody.data.wallet.availableBalance, 2_500_000);
    assert.ok(admin._id);
  });
});
