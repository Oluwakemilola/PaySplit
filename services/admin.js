import mongoose from 'mongoose';
import {
  KYC_STATUSES,
  ROLES,
  SALARY_ACCOUNT_STATUSES,
  SALARY_PAYMENT_SOURCES,
  SPLIT_RULE_STATUSES
} from '../config/constants.js';
import { AdminPayinRun } from '../models/AdminPayinRun.js';
import { Beneficiary } from '../models/Beneficiary.js';
import { ExecutionItem } from '../models/ExecutionItem.js';
import { KycRecord } from '../models/KycRecord.js';
import { ReconciliationIssue } from '../models/ReconciliationIssue.js';
import { SalaryAccount } from '../models/SalaryAccount.js';
import { SalaryPayment } from '../models/SalaryPayment.js';
import { SplitExecution } from '../models/SplitExecution.js';
import { SplitRule } from '../models/SplitRule.js';
import { Transfer } from '../models/Transfer.js';
import { User } from '../models/User.js';
import { Wallet } from '../models/Wallet.js';
import { ApiError } from '../utils/ApiError.js';
import { assertPositiveKobo } from '../utils/money.js';

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function evaluatePayinEligibility(user, salaryAccount) {
  if (!user.emailVerified) {
    return { eligible: false, reason: 'EMAIL_NOT_VERIFIED' };
  }
  if (user.kycStatus !== KYC_STATUSES.APPROVED) {
    return { eligible: false, reason: 'KYC_NOT_APPROVED' };
  }
  if (!salaryAccount) {
    return { eligible: false, reason: 'SALARY_ACCOUNT_NOT_PROVISIONED' };
  }
  if (salaryAccount.status !== SALARY_ACCOUNT_STATUSES.ACTIVE) {
    return { eligible: false, reason: `SALARY_ACCOUNT_${salaryAccount.status}` };
  }
  return { eligible: true, reason: null };
}

/**
 * Responsibility: Provide admin platform analytics, user/transaction inspection, test pay-in initiation, and audit logging.
 * Inputs: Admin actor identity, search/filter queries, target user IDs, and test pay-in amounts.
 * Outputs: Sanitized user views (masked PII), platform salary stats, and webhook-backed AdminPayinRun records.
 * Dependencies: models/*, providers/payment/index.js, services/ledger.js, services/audit.js, utils/money.js.
 */
export function createAdminService({
  UserModel = User,
  KycRecordModel = KycRecord,
  SalaryAccountModel = SalaryAccount,
  SalaryPaymentModel = SalaryPayment,
  WalletModel = Wallet,
  BeneficiaryModel = Beneficiary,
  SplitRuleModel = SplitRule,
  SplitExecutionModel = SplitExecution,
  ExecutionItemModel = ExecutionItem,
  TransferModel = Transfer,
  AdminPayinRunModel = AdminPayinRun,
  ReconciliationIssueModel = ReconciliationIssue,
  ledgerService,
  paymentProvider,
  auditService
}) {
  return {
    async getStats() {
      const [totalUsers, verifiedUsers, unverifiedUsers, salaryAgg] = await Promise.all([
        UserModel.countDocuments({ role: ROLES.USER }),
        UserModel.countDocuments({ role: ROLES.USER, kycStatus: KYC_STATUSES.APPROVED }),
        UserModel.countDocuments({ role: ROLES.USER, kycStatus: { $ne: KYC_STATUSES.APPROVED } }),
        SalaryPaymentModel.aggregate([
          {
            $group: {
              _id: '$source',
              totalAmount: { $sum: '$amount' },
              count: { $sum: 1 }
            }
          }
        ])
      ]);

      let liveSalaryKobo = 0;
      let adminTestSalaryKobo = 0;
      for (const row of salaryAgg) {
        if (row._id === SALARY_PAYMENT_SOURCES.ADMIN_TEST) {
          adminTestSalaryKobo = row.totalAmount;
        } else {
          liveSalaryKobo += row.totalAmount;
        }
      }

      return {
        totalUsers,
        verifiedUsers,
        unverifiedUsers,
        totalConfirmedSalaryKobo: liveSalaryKobo,
        adminTestSalaryKobo
      };
    },

    async listUsers({ q, kycStatus, page, limit, skip }) {
      const filter = { role: ROLES.USER };
      if (kycStatus) {
        filter.kycStatus = kycStatus;
      }
      if (q) {
        const regex = new RegExp(escapeRegex(q), 'i');
        filter.$or = [{ firstName: regex }, { lastName: regex }, { email: regex }];
      }

      const [users, total] = await Promise.all([
        UserModel.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
        UserModel.countDocuments(filter)
      ]);

      const userIds = users.map((u) => u._id);
      const accounts = userIds.length
        ? await SalaryAccountModel.find({ userId: { $in: userIds } }).lean()
        : [];
      const accountByUser = new Map(accounts.map((a) => [String(a.userId), a]));

      const items = users.map((user) => {
        const account = accountByUser.get(String(user._id)) || null;
        return {
          id: String(user._id),
          firstName: user.firstName,
          lastName: user.lastName,
          email: user.email,
          emailVerified: user.emailVerified,
          kycStatus: user.kycStatus,
          country: user.country,
          phone: user.phone,
          salaryAccountStatus: account?.status || null,
          payinEligibility: evaluatePayinEligibility(user, account),
          createdAt: user.createdAt
        };
      });

      return { items, total, page, limit };
    },

    async getUserDetail(targetUserId) {
      const user = await UserModel.findById(targetUserId).lean();
      if (!user) {
        throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
      }

      const [
        kyc,
        salaryAccount,
        salaryPayments,
        wallets,
        beneficiaries,
        splitRules,
        splitExecutions
      ] = await Promise.all([
        KycRecordModel.findOne({ userId: user._id }).lean(),
        SalaryAccountModel.findOne({ userId: user._id }).lean(),
        SalaryPaymentModel.find({ userId: user._id }).sort({ createdAt: -1 }).lean(),
        WalletModel.find({ userId: user._id }).sort({ createdAt: -1 }).lean(),
        BeneficiaryModel.find({ userId: user._id }).sort({ createdAt: -1 }).lean(),
        SplitRuleModel.find({ userId: user._id }).sort({ priority: 1, createdAt: 1 }).lean(),
        SplitExecutionModel.find({ userId: user._id }).sort({ createdAt: -1 }).lean()
      ]);

      const walletViews = await Promise.all(
        wallets.map(async (wallet) => {
          const summary = await ledgerService.getWalletSummary(user._id, wallet._id);
          return {
            id: String(wallet._id),
            name: wallet.name,
            category: wallet.category,
            targetAmount: wallet.targetAmount,
            availableBalance: summary.availableBalance,
            deletedAt: wallet.deletedAt
          };
        })
      );

      return {
        user: {
          id: String(user._id),
          firstName: user.firstName,
          lastName: user.lastName,
          email: user.email,
          role: user.role,
          emailVerified: user.emailVerified,
          kycStatus: user.kycStatus,
          country: user.country,
          phone: user.phone,
          employerName: user.employerName,
          monthlySalary: user.monthlySalary,
          expectedPayday: user.expectedPayday,
          createdAt: user.createdAt
        },
        kyc: kyc
          ? {
              provider: kyc.provider,
              idType: kyc.idType,
              idNumberMasked: kyc.idNumberMasked,
              status: kyc.status,
              verifiedAt: kyc.verifiedAt
            }
          : null,
        salaryAccount: salaryAccount
          ? {
              id: String(salaryAccount._id),
              status: salaryAccount.status,
              accountName: salaryAccount.accountName,
              accountNumber: salaryAccount.accountNumber,
              bankName: salaryAccount.bankName
            }
          : null,
        payinEligibility: evaluatePayinEligibility(user, salaryAccount),
        salaryPayments,
        wallets: walletViews,
        beneficiaries: beneficiaries.map((b) => ({
          id: String(b._id),
          name: b.name,
          category: b.category,
          bankName: b.bankName,
          accountNumberMasked: b.accountNumberMasked,
          accountName: b.accountName,
          deletedAt: b.deletedAt
        })),
        splitRules,
        splitExecutions
      };
    },

    async listSalaryTransactions({ userId, status, source, from, to, page, limit, skip }) {
      const filter = {};
      if (userId) filter.userId = userId;
      if (status) filter.status = status;
      if (source) filter.source = source;
      if (from || to) {
        filter.createdAt = {};
        if (from) filter.createdAt.$gte = new Date(from);
        if (to) filter.createdAt.$lte = new Date(to);
      }

      const [payments, total] = await Promise.all([
        SalaryPaymentModel.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
        SalaryPaymentModel.countDocuments(filter)
      ]);

      const userIds = [...new Set(payments.map((p) => p.userId))];
      const users = userIds.length
        ? await UserModel.find({ _id: { $in: userIds } }).select('firstName lastName email').lean()
        : [];
      const userMap = new Map(users.map((u) => [String(u._id), u]));

      return {
        items: payments.map((p) => {
          const u = userMap.get(String(p.userId));
          return {
            ...p,
            id: String(p._id),
            user: u ? { id: String(u._id), firstName: u.firstName, lastName: u.lastName, email: u.email } : null
          };
        }),
        total,
        page,
        limit
      };
    },

    async getSalaryTransactionDetail(paymentId) {
      const payment = await SalaryPaymentModel.findById(paymentId).lean();
      if (!payment) {
        throw ApiError.notFound('Salary transaction not found', 'SALARY_PAYMENT_NOT_FOUND');
      }

      const [user, salaryAccount, execution] = await Promise.all([
        UserModel.findById(payment.userId).select('firstName lastName email kycStatus').lean(),
        SalaryAccountModel.findById(payment.salaryAccountId).lean(),
        SplitExecutionModel.findOne({ salaryPaymentId: payment._id }).lean()
      ]);

      let items = [];
      let transfers = [];
      if (execution) {
        [items, transfers] = await Promise.all([
          ExecutionItemModel.find({ executionId: execution._id }).sort({ priority: 1 }).lean(),
          TransferModel.find({ executionId: execution._id }).lean()
        ]);
      }

      return {
        ...payment,
        id: String(payment._id),
        user,
        salaryAccount,
        execution: execution ? { ...execution, id: String(execution._id), items, transfers } : null
      };
    },

    async initiateAdminPayin({ adminId, targetUserId, amount }, reqMeta = {}) {
      assertPositiveKobo(amount, 'amount');

      const targetUser = await UserModel.findById(targetUserId).lean();
      if (!targetUser || targetUser.role !== ROLES.USER) {
        throw ApiError.notFound('Target customer not found', 'USER_NOT_FOUND');
      }

      const salaryAccount = await SalaryAccountModel.findOne({ userId: targetUser._id }).lean();
      const eligibility = evaluatePayinEligibility(targetUser, salaryAccount);
      if (!eligibility.eligible) {
        throw ApiError.unprocessable(
          `Target user is not eligible for salary pay-in (${eligibility.reason})`,
          'TARGET_USER_INELIGIBLE',
          eligibility
        );
      }

      const activeRules = await SplitRuleModel.find({
        userId: targetUser._id,
        status: SPLIT_RULE_STATUSES.ACTIVE,
        deletedAt: null
      })
        .sort({ priority: 1, createdAt: 1 })
        .lean();

      const runId = new mongoose.Types.ObjectId();
      const providerReference = `adm_${String(runId).toLowerCase()}`;

      let initResult;
      try {
        initResult = await paymentProvider.initializeTestPayin({
          email: targetUser.email,
          amount,
          reference: providerReference,
          metadata: {
            source: SALARY_PAYMENT_SOURCES.ADMIN_TEST,
            adminPayinRunId: String(runId),
            salaryAccountId: String(salaryAccount._id),
            userId: String(targetUser._id),
            adminId: String(adminId),
            receiverAccountNumber: salaryAccount.accountNumber
          }
        });
      } catch (err) {
        const failedRun = await AdminPayinRunModel.create({
          _id: runId,
          adminId,
          userId: targetUser._id,
          salaryAccountId: salaryAccount._id,
          amount,
          providerReference,
          status: 'FAILED',
          failureReason: err.message
        });
        await auditService.record({
          actorId: adminId,
          role: ROLES.ADMIN,
          action: 'ADMIN_PAYIN_FAILED',
          entity: 'AdminPayinRun',
          entityId: failedRun._id,
          meta: { targetUserId: String(targetUser._id), amount, reason: err.message },
          ...reqMeta
        });
        throw err;
      }

      const run = await AdminPayinRunModel.create({
        _id: runId,
        adminId,
        userId: targetUser._id,
        salaryAccountId: salaryAccount._id,
        amount,
        providerReference: initResult.reference || providerReference,
        authorizationUrl: initResult.authorizationUrl || null,
        status: 'PENDING'
      });

      await auditService.record({
        actorId: adminId,
        role: ROLES.ADMIN,
        action: 'ADMIN_PAYIN_INITIATED',
        entity: 'AdminPayinRun',
        entityId: run._id,
        meta: {
          targetUserId: String(targetUser._id),
          amount,
          providerReference: run.providerReference
        },
        ...reqMeta
      });

      return {
        id: String(run._id),
        status: run.status,
        amount: run.amount,
        currency: run.currency,
        providerReference: run.providerReference,
        authorizationUrl: run.authorizationUrl,
        salaryAccount: {
          accountName: salaryAccount.accountName,
          accountNumber: salaryAccount.accountNumber,
          bankName: salaryAccount.bankName
        },
        activeRulesPreview: activeRules.map((r) => ({
          id: String(r._id),
          name: r.name,
          destinationType: r.destinationType,
          allocationType: r.allocationType,
          value: r.value,
          priority: r.priority
        })),
        createdAt: run.createdAt
      };
    },

    async listAdminPayins({ userId, status, page, limit, skip }) {
      const filter = {};
      if (userId) filter.userId = userId;
      if (status) filter.status = status;

      const [runs, total] = await Promise.all([
        AdminPayinRunModel.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
        AdminPayinRunModel.countDocuments(filter)
      ]);

      return {
        items: runs.map((r) => ({ ...r, id: String(r._id) })),
        total,
        page,
        limit
      };
    },

    async getAdminPayinDetail(runId) {
      const run = await AdminPayinRunModel.findById(runId).lean();
      if (!run) {
        throw ApiError.notFound('Admin pay-in run not found', 'ADMIN_PAYIN_NOT_FOUND');
      }

      const [user, salaryPayment, execution, items] = await Promise.all([
        UserModel.findById(run.userId).select('firstName lastName email').lean(),
        run.salaryPaymentId ? SalaryPaymentModel.findById(run.salaryPaymentId).lean() : null,
        run.executionId ? SplitExecutionModel.findById(run.executionId).lean() : null,
        run.executionId
          ? ExecutionItemModel.find({ executionId: run.executionId }).sort({ priority: 1 }).lean()
          : []
      ]);

      return {
        ...run,
        id: String(run._id),
        user,
        salaryPayment,
        execution: execution ? { ...execution, id: String(execution._id), items } : null
      };
    },

    async updateAdminMe(adminId, updates, reqMeta = {}) {
      const patch = {};
      if (updates.firstName !== undefined) patch.firstName = updates.firstName.trim();
      if (updates.lastName !== undefined) patch.lastName = updates.lastName.trim();
      if (updates.phone !== undefined) patch.phone = updates.phone.trim();

      const admin = await UserModel.findOneAndUpdate(
        { _id: adminId, role: ROLES.ADMIN },
        { $set: patch },
        { returnDocument: 'after', runValidators: true }
      ).lean();

      if (!admin) {
        throw ApiError.notFound('Admin user not found', 'USER_NOT_FOUND');
      }

      await auditService.record({
        actorId: admin._id,
        role: ROLES.ADMIN,
        action: 'ADMIN_PROFILE_UPDATED',
        entity: 'User',
        entityId: admin._id,
        meta: { updatedFields: Object.keys(patch) },
        ...reqMeta
      });

      return {
        id: String(admin._id),
        firstName: admin.firstName,
        lastName: admin.lastName,
        email: admin.email,
        phone: admin.phone,
        role: admin.role
      };
    },

    async listReconciliationIssues({ status, page, limit, skip }) {
      const filter = {};
      if (status) {
        filter.status = status;
      }
      const [issues, total] = await Promise.all([
        ReconciliationIssueModel.find(filter)
          .sort({ detectedAt: -1 })
          .skip(skip)
          .limit(limit)
          .lean(),
        ReconciliationIssueModel.countDocuments(filter)
      ]);
      return {
        items: issues.map((issue) => ({ ...issue, id: String(issue._id) })),
        total,
        page,
        limit
      };
    }
  };
}
