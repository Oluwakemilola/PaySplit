import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { JOURNAL_TYPES, TRANSACTION_TYPES, TRANSFER_STATUSES } from '../../config/constants.js';
import { createDashboardService } from '../../services/dashboard.js';
import { createDataExportService } from '../../services/dataExport.js';
import { createTransactionService } from '../../services/transaction.js';

describe('Phase 7: Transactions, JSON receipts, CSV statement reconciliation, dashboard, analytics, export', () => {
  const userId = 'user-1';
  const walletId = 'wallet-1';
  const benId = 'ben-1';
  const trSuccessId = 'tr-success';
  const trPendingId = 'tr-pending';

  const journals = [
    {
      _id: 'j1',
      userId,
      reference: 'payin:sp1',
      type: JOURNAL_TYPES.PAY_IN,
      transactionType: TRANSACTION_TYPES.SALARY_RECEIVED,
      salaryPaymentId: 'sp1',
      amount: 60_000_000,
      currency: 'NGN',
      description: 'Salary payment received',
      createdAt: new Date('2026-03-05T10:00:00Z')
    },
    {
      _id: 'j2',
      userId,
      reference: 'alloc:i1',
      type: JOURNAL_TYPES.WALLET_ALLOCATION,
      transactionType: TRANSACTION_TYPES.WALLET_ALLOCATION,
      walletId,
      amount: 20_000_000,
      currency: 'NGN',
      description: 'Wallet allocation',
      createdAt: new Date('2026-03-05T10:01:00Z')
    },
    {
      _id: 'j3',
      userId,
      reference: 'hold:i2',
      type: JOURNAL_TYPES.PAYOUT_HOLD,
      transactionType: TRANSACTION_TYPES.BENEFICIARY_TRANSFER,
      beneficiaryId: benId,
      transferId: trSuccessId,
      amount: 10_000_000,
      currency: 'NGN',
      description: 'Beneficiary payout hold',
      createdAt: new Date('2026-03-05T10:02:00Z')
    },
    {
      _id: 'j4',
      userId,
      reference: 'settle:tr-success',
      type: JOURNAL_TYPES.PAYOUT_SETTLE,
      transactionType: TRANSACTION_TYPES.BENEFICIARY_TRANSFER,
      beneficiaryId: benId,
      transferId: trSuccessId,
      amount: 10_000_000,
      currency: 'NGN',
      description: 'Beneficiary payout settled',
      createdAt: new Date('2026-03-05T10:03:00Z')
    },
    {
      _id: 'j5',
      userId,
      reference: 'hold:i3',
      type: JOURNAL_TYPES.PAYOUT_HOLD,
      transactionType: TRANSACTION_TYPES.BENEFICIARY_TRANSFER,
      beneficiaryId: benId,
      transferId: trPendingId,
      amount: 5_000_000,
      currency: 'NGN',
      description: '=CMD|calc',
      createdAt: new Date('2026-03-05T10:04:00Z')
    }
  ];

  function makeQueryList(rows) {
    return {
      sort() {
        return this;
      },
      skip(n) {
        rows = rows.slice(n);
        return this;
      },
      limit(n) {
        rows = rows.slice(0, n);
        return this;
      },
      select() {
        return this;
      },
      lean: async () => rows
    };
  }

  function makeMocks() {
    const JournalModel = {
      find(filter) {
        let rows = journals.filter((j) => {
          if (filter.userId && j.userId !== filter.userId) return false;
          if (filter.type?.$ne && j.type === filter.type.$ne) return false;
          if (filter.type?.$in && !filter.type.$in.includes(j.type)) return false;
          if (filter.transactionType && j.transactionType !== filter.transactionType) return false;
          if (filter.createdAt?.$gte && j.createdAt < filter.createdAt.$gte) return false;
          if (filter.createdAt?.$lte && j.createdAt > filter.createdAt.$lte) return false;
          return true;
        });
        return makeQueryList(rows);
      },
      findOne(filter) {
        const found = journals.find((j) => j._id === filter._id && j.userId === filter.userId) || null;
        return { lean: async () => found };
      },
      async countDocuments(filter) {
        return (await JournalModel.find(filter).lean()).length;
      }
    };

    const TransferModel = {
      find() {
        return makeQueryList([
          { _id: trSuccessId, reference: 'i2-a1', status: TRANSFER_STATUSES.SUCCESS, amount: 10_000_000 },
          { _id: trPendingId, reference: 'i3-a1', status: TRANSFER_STATUSES.PENDING, amount: 5_000_000 }
        ]);
      }
    };

    const WalletModel = {
      find() {
        return makeQueryList([
          { _id: walletId, name: 'Savings Vault', category: 'SAVINGS', targetAmount: 50_000_000 }
        ]);
      }
    };

    const BeneficiaryModel = {
      find() {
        return makeQueryList([
          {
            _id: benId,
            name: 'Mother',
            category: 'FAMILY',
            bankName: 'GTBank',
            accountNumberMasked: '******6789'
          }
        ]);
      }
    };

    const SalaryAccountModel = {
      findOne() {
        return {
          select() {
            return this;
          },
          lean: async () => ({
            status: 'ACTIVE',
            accountName: 'PAYSPLIT/ADA',
            accountNumber: '9912345678',
            bankName: 'Test Bank'
          })
        };
      }
    };

    const SalaryPaymentModel = {
      find() {
        return makeQueryList([{ _id: 'sp1', providerReference: 'PSK_1', amount: 60_000_000 }]);
      },
      async countDocuments() {
        return 0;
      }
    };

    const UserModel = {
      findById() {
        return {
          select() {
            return this;
          },
          lean: async () => ({
            _id: userId,
            firstName: 'Ada',
            lastName: 'Obi',
            email: 'ada@example.com',
            emailVerified: true,
            country: 'NG',
            phone: '+2348012345678',
            kycStatus: 'APPROVED',
            expectedPayday: 25
          })
        };
      }
    };

    const ledgerService = {
      async getUserAccountBalances() {
        return {
          collectionBalance: 25_000_000,
          inFlightBalance: 5_000_000,
          totalWalletBalance: 20_000_000
        };
      },
      async getWalletSummary() {
        return { availableBalance: 20_000_000, totalAllocated: 20_000_000, totalMovedToSalary: 0, pendingAmount: 0 };
      }
    };

    return {
      JournalModel,
      TransferModel,
      WalletModel,
      BeneficiaryModel,
      SalaryAccountModel,
      SalaryPaymentModel,
      UserModel,
      ledgerService
    };
  }

  it('reconciles CSV statement totals with journals and rejects receipts for pending transfers', async () => {
    const mocks = makeMocks();
    const txService = createTransactionService(mocks);

    const list = await txService.listTransactions(userId, {}, { page: 1, limit: 20, skip: 0 });
    assert.equal(list.total, 4);

    // Pending transaction receipt is rejected; completed transaction returns JSON receipt.
    await assert.rejects(() => txService.getReceipt(userId, 'j5'), {
      statusCode: 422,
      code: 'RECEIPT_NOT_AVAILABLE'
    });
    const receipt = await txService.getReceipt(userId, 'j3');
    assert.equal(receipt.amount, 10_000_000);
    assert.equal(receipt.status, 'SUCCESS');

    // Cross-user transaction access returns 404.
    await assert.rejects(() => txService.getTransaction('other-user', 'j1'), { statusCode: 404 });

    const statement = await txService.generateStatement(userId, {
      from: '2026-03-01T00:00:00Z',
      to: '2026-03-31T23:59:59Z'
    });
    assert.deepEqual(statement.totals, {
      salaryReceivedKobo: 60_000_000,
      walletAllocationsKobo: 20_000_000,
      beneficiaryHoldsKobo: 15_000_000,
      beneficiarySettledKobo: 10_000_000,
      reversalsKobo: 0,
      walletToSalaryKobo: 0,
      netCollectionDeltaKobo: 25_000_000
    });
    // CSV neutralizes formula injection (=CMD|calc -> '=CMD|calc).
    assert.ok(statement.csv.includes("'=CMD|calc"));
  });

  it('computes dashboard without counting internal allocations as income or pending payouts as transferred', async () => {
    const mocks = makeMocks();
    const txService = createTransactionService(mocks);
    const dashboardService = createDashboardService({
      ...mocks,
      SplitRuleModel: { async countDocuments() { return 2; } },
      SplitExecutionModel: { find: () => makeQueryList([]) },
      transactionService: txService
    });

    const dash = await dashboardService.getDashboard(userId, {
      from: '2026-03-01T00:00:00Z',
      to: '2026-03-31T23:59:59Z'
    });

    assert.equal(dash.periodSummary.salaryReceived, 60_000_000);
    assert.equal(dash.periodSummary.totalWalletAllocated, 20_000_000);
    // Only j4 (settled 10M) counts as transferred; j5 (pending 5M) is excluded from success.
    assert.equal(dash.periodSummary.totalBeneficiaryTransferred, 10_000_000);
    assert.equal(dash.periodSummary.totalAllocated, 30_000_000);
    assert.equal(dash.periodSummary.remainingInCollection, 25_000_000);
    assert.equal(dash.expectedSchedule.isEstimated, true);
    assert.match(dash.expectedSchedule.label, /Expected/i);

    const allocAnalytics = await dashboardService.getAllocationAnalytics(userId);
    assert.equal(allocAnalytics.totalAllocated, 30_000_000);
    assert.equal(allocAnalytics.breakdown.length, 2);

    const cashflow = await dashboardService.getCashflowAnalytics(userId, { months: 3 });
    assert.equal(cashflow.series.length, 3);
  });

  it('exports user data without exposing secrets or encrypted BVN/account numbers', async () => {
    const mocks = makeMocks();
    const txService = createTransactionService(mocks);
    const exportService = createDataExportService({
      ...mocks,
      KycRecordModel: {
        findOne: () => ({
          lean: async () => ({
            country: 'NG',
            provider: 'QOREID',
            idType: 'BVN',
            idNumberMasked: '*******2222',
            idNumberEncrypted: 'SECRET_CIPHER',
            status: 'APPROVED'
          })
        })
      },
      SplitRuleModel: { find: () => makeQueryList([]) },
      SplitExecutionModel: { find: () => makeQueryList([]) },
      ExecutionItemModel: { find: () => makeQueryList([]) },
      NotificationModel: { find: () => makeQueryList([]) },
      transactionService: txService
    });

    const exported = await exportService.exportUserData(userId);
    const serialized = JSON.stringify(exported);
    assert.equal(serialized.includes('SECRET_CIPHER'), false);
    assert.equal(exported.kyc.idNumberMasked, '*******2222');
    assert.equal(exported.beneficiaries[0].accountNumberMasked, '******6789');
  });
});
