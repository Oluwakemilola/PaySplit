import {
  CURRENCY_NGN,
  DESTINATION_TYPES,
  JOURNAL_TYPES,
  SALARY_PAYMENT_STATUSES
} from '../config/constants.js';
import { Beneficiary } from '../models/Beneficiary.js';
import { Journal } from '../models/Journal.js';
import { SalaryAccount } from '../models/SalaryAccount.js';
import { SalaryPayment } from '../models/SalaryPayment.js';
import { SplitExecution } from '../models/SplitExecution.js';
import { SplitRule } from '../models/SplitRule.js';
import { User } from '../models/User.js';
import { Wallet } from '../models/Wallet.js';
import { ApiError } from '../utils/ApiError.js';
import { getNextExpectedPayday } from '../utils/dates.js';
import { buildEligibility, buildOnboarding } from './user.js';

function defaultPeriodBounds(now = new Date()) {
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999));
  return { from, to };
}

/**
 * Responsibility: Compute ledger-authoritative dashboard summaries and cashflow/allocation analytics.
 * Inputs: Authenticated userId and optional period/month filters.
 * Outputs: Dashboard balances, period salary/allocation totals, expected date estimates, and analytics series.
 * Dependencies: models/*, services/ledger.js, services/transaction.js, services/user.js, utils/dates.js.
 */
export function createDashboardService({
  UserModel = User,
  SalaryAccountModel = SalaryAccount,
  SalaryPaymentModel = SalaryPayment,
  SplitRuleModel = SplitRule,
  SplitExecutionModel = SplitExecution,
  WalletModel = Wallet,
  BeneficiaryModel = Beneficiary,
  JournalModel = Journal,
  ledgerService,
  transactionService
}) {
  return {
    async getDashboard(userId, { from, to } = {}) {
      const bounds = defaultPeriodBounds();
      const fromDate = from ? new Date(from) : bounds.from;
      const toDate = to ? new Date(to) : bounds.to;

      const [
        user,
        salaryAccount,
        balances,
        periodJournals,
        wallets,
        ruleCount,
        eligiblePaymentCount,
        recentSplits,
        recentTxResult
      ] = await Promise.all([
        UserModel.findById(userId).lean(),
        SalaryAccountModel.findOne({ userId }).lean(),
        ledgerService.getUserAccountBalances(userId),
        JournalModel.find({
          userId,
          createdAt: { $gte: fromDate, $lte: toDate }
        }).lean(),
        WalletModel.find({ userId, deletedAt: null }).sort({ createdAt: -1 }).lean(),
        SplitRuleModel.countDocuments({ userId, deletedAt: null }),
        SalaryPaymentModel.countDocuments({ userId, status: SALARY_PAYMENT_STATUSES.RECEIVED }),
        SplitExecutionModel.find({ userId }).sort({ createdAt: -1 }).limit(5).lean(),
        transactionService.listTransactions(userId, {}, { page: 1, limit: 5, skip: 0 })
      ]);

      if (!user) {
        throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
      }

      let salaryReceived = 0;
      let totalWalletAllocated = 0;
      let totalBeneficiaryTransferred = 0;

      // Internal wallet allocations never count as new salary income; only settled payouts count as transferred.
      for (const journal of periodJournals) {
        if (journal.type === JOURNAL_TYPES.PAY_IN) {
          salaryReceived += journal.amount;
        } else if (journal.type === JOURNAL_TYPES.WALLET_ALLOCATION) {
          totalWalletAllocated += journal.amount;
        } else if (journal.type === JOURNAL_TYPES.PAYOUT_SETTLE) {
          totalBeneficiaryTransferred += journal.amount;
        }
      }

      const walletCards = await Promise.all(
        wallets.map(async (wallet) => {
          const summary = await ledgerService.getWalletSummary(userId, wallet._id);
          return {
            id: String(wallet._id),
            name: wallet.name,
            category: wallet.category,
            targetAmount: wallet.targetAmount ?? null,
            availableBalance: summary.availableBalance,
            currency: wallet.currency || CURRENCY_NGN
          };
        })
      );

      const onboarding = buildOnboarding(user, {
        hasSalaryAccount: Boolean(salaryAccount && salaryAccount.status === 'ACTIVE'),
        hasSplitRule: ruleCount > 0
      });
      const eligibility = buildEligibility(user);

      const nextExpectedDate = getNextExpectedPayday(user.expectedPayday);
      const setupPrompts = [];
      if (!onboarding.emailVerified) setupPrompts.push('VERIFY_EMAIL');
      else if (!onboarding.profileCompleted) setupPrompts.push('COMPLETE_PROFILE');
      else if (!onboarding.kycCompleted) setupPrompts.push('COMPLETE_KYC');
      else if (!onboarding.salaryAccountProvisioned) setupPrompts.push('PROVISION_SALARY_ACCOUNT');
      if (!onboarding.hasSplitRule) setupPrompts.push('CREATE_SPLIT_RULE');

      return {
        currency: CURRENCY_NGN,
        salaryAccount: salaryAccount
          ? {
              status: salaryAccount.status,
              accountName: salaryAccount.accountName,
              accountNumber: salaryAccount.accountNumber,
              bankName: salaryAccount.bankName,
              balance: balances.collectionBalance
            }
          : null,
        balances: {
          collectionBalance: balances.collectionBalance,
          inFlightBalance: balances.inFlightBalance,
          totalWalletBalance: balances.totalWalletBalance
        },
        periodSummary: {
          from: fromDate.toISOString(),
          to: toDate.toISOString(),
          salaryReceived,
          totalWalletAllocated,
          totalBeneficiaryTransferred,
          totalAllocated: totalWalletAllocated + totalBeneficiaryTransferred,
          remainingInCollection: balances.collectionBalance
        },
        expectedSchedule: {
          expectedPayday: user.expectedPayday,
          nextExpectedSalaryDate: nextExpectedDate,
          nextExpectedSplitDate: nextExpectedDate,
          isEstimated: true,
          label: 'Expected (not confirmed)'
        },
        runNowAvailable: eligibility.canTransact && eligiblePaymentCount > 0,
        eligibleUnallocatedPaymentsCount: eligiblePaymentCount,
        wallets: walletCards,
        recentSplits: recentSplits.map((s) => ({
          id: String(s._id),
          trigger: s.trigger,
          salaryAmount: s.salaryAmount,
          totalAllocated: s.totalAllocated,
          remainder: s.remainder,
          status: s.status,
          createdAt: s.createdAt
        })),
        recentTransactions: recentTxResult.items,
        onboarding,
        eligibility,
        setupPrompts
      };
    },

    async getCashflowAnalytics(userId, { months = 6 } = {}) {
      const now = new Date();
      const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (months - 1), 1));

      const journals = await JournalModel.find({
        userId,
        createdAt: { $gte: start }
      }).lean();

      const buckets = new Map();
      for (let i = 0; i < months; i += 1) {
        const d = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + i, 1));
        const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
        buckets.set(key, {
          month: key,
          salaryReceived: 0,
          walletAllocated: 0,
          beneficiaryTransferred: 0,
          reversed: 0
        });
      }

      for (const j of journals) {
        const d = new Date(j.createdAt);
        const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
        const bucket = buckets.get(key);
        if (!bucket) continue;
        if (j.type === JOURNAL_TYPES.PAY_IN) bucket.salaryReceived += j.amount;
        if (j.type === JOURNAL_TYPES.WALLET_ALLOCATION) bucket.walletAllocated += j.amount;
        if (j.type === JOURNAL_TYPES.PAYOUT_SETTLE) bucket.beneficiaryTransferred += j.amount;
        if (j.type === JOURNAL_TYPES.PAYOUT_REVERSAL) bucket.reversed += j.amount;
      }

      return {
        currency: CURRENCY_NGN,
        months,
        series: [...buckets.values()]
      };
    },

    async getAllocationAnalytics(userId, { from, to } = {}) {
      const match = {
        userId,
        type: { $in: [JOURNAL_TYPES.WALLET_ALLOCATION, JOURNAL_TYPES.PAYOUT_SETTLE] }
      };
      if (from || to) {
        match.createdAt = {};
        if (from) match.createdAt.$gte = new Date(from);
        if (to) match.createdAt.$lte = new Date(to);
      }

      const journals = await JournalModel.find(match).lean();
      const [wallets, beneficiaries] = await Promise.all([
        WalletModel.find({ userId }).select('name category').lean(),
        BeneficiaryModel.find({ userId }).select('name category').lean()
      ]);

      const walletMap = new Map(wallets.map((w) => [String(w._id), w]));
      const benMap = new Map(beneficiaries.map((b) => [String(b._id), b]));

      const grouped = new Map();
      let totalAllocated = 0;

      for (const j of journals) {
        const isWallet = j.type === JOURNAL_TYPES.WALLET_ALLOCATION;
        const destId = String(isWallet ? j.walletId : j.beneficiaryId);
        const key = `${isWallet ? DESTINATION_TYPES.WALLET : DESTINATION_TYPES.BENEFICIARY}:${destId}`;
        const dest = isWallet ? walletMap.get(destId) : benMap.get(destId);

        if (!grouped.has(key)) {
          grouped.set(key, {
            destinationType: isWallet ? DESTINATION_TYPES.WALLET : DESTINATION_TYPES.BENEFICIARY,
            destinationId: destId,
            destinationName: dest?.name || 'Deleted Destination',
            category: dest?.category || null,
            totalAmount: 0
          });
        }
        grouped.get(key).totalAmount += j.amount;
        totalAllocated += j.amount;
      }

      const breakdown = [...grouped.values()].map((item) => ({
        ...item,
        shareBasisPoints:
          totalAllocated > 0 ? Math.floor((item.totalAmount * 10000) / totalAllocated) : 0
      }));

      return {
        currency: CURRENCY_NGN,
        totalAllocated,
        breakdown
      };
    }
  };
}
