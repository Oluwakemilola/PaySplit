import { Beneficiary } from '../models/Beneficiary.js';
import { ExecutionItem } from '../models/ExecutionItem.js';
import { KycRecord } from '../models/KycRecord.js';
import { Notification } from '../models/Notification.js';
import { SalaryAccount } from '../models/SalaryAccount.js';
import { SalaryPayment } from '../models/SalaryPayment.js';
import { SplitExecution } from '../models/SplitExecution.js';
import { SplitRule } from '../models/SplitRule.js';
import { Transfer } from '../models/Transfer.js';
import { User } from '../models/User.js';
import { Wallet } from '../models/Wallet.js';
import { ApiError } from '../utils/ApiError.js';

/**
 * Responsibility: Compile a sanitized, portable JSON export of a user's PaySplit records for privacy compliance.
 * Inputs: Authenticated userId and transaction projection service.
 * Outputs: Sanitized user data export object (never includes passwords, OTPs, or encrypted BVN/NIN/account blobs).
 * Dependencies: models/*, services/transaction.js, utils/ApiError.js.
 */
export function createDataExportService({
  UserModel = User,
  KycRecordModel = KycRecord,
  SalaryAccountModel = SalaryAccount,
  WalletModel = Wallet,
  BeneficiaryModel = Beneficiary,
  SplitRuleModel = SplitRule,
  SalaryPaymentModel = SalaryPayment,
  SplitExecutionModel = SplitExecution,
  ExecutionItemModel = ExecutionItem,
  TransferModel = Transfer,
  NotificationModel = Notification,
  transactionService
} = {}) {
  return {
    async exportUserData(userId) {
      const user = await UserModel.findById(userId).lean();
      if (!user) {
        throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
      }

      const [
        kyc,
        salaryAccount,
        wallets,
        beneficiaries,
        splitRules,
        salaryPayments,
        splitExecutions,
        executionItems,
        transfers,
        notifications,
        txPage
      ] = await Promise.all([
        KycRecordModel.findOne({ userId }).lean(),
        SalaryAccountModel.findOne({ userId }).lean(),
        WalletModel.find({ userId }).lean(),
        BeneficiaryModel.find({ userId }).lean(),
        SplitRuleModel.find({ userId }).lean(),
        SalaryPaymentModel.find({ userId }).sort({ createdAt: -1 }).lean(),
        SplitExecutionModel.find({ userId }).sort({ createdAt: -1 }).lean(),
        ExecutionItemModel.find({ userId }).sort({ createdAt: -1 }).lean(),
        TransferModel.find({ userId }).sort({ createdAt: -1 }).lean(),
        NotificationModel.find({ userId }).sort({ createdAt: -1 }).lean(),
        transactionService.listTransactions(userId, {}, { page: 1, limit: 1000, skip: 0 })
      ]);

      return {
        exportedAt: new Date().toISOString(),
        profile: {
          id: String(user._id),
          firstName: user.firstName,
          lastName: user.lastName,
          email: user.email,
          country: user.country,
          phone: user.phone,
          employerName: user.employerName,
          monthlySalary: user.monthlySalary,
          expectedPayday: user.expectedPayday,
          emailVerified: user.emailVerified,
          kycStatus: user.kycStatus,
          notificationPreferences: user.notificationPreferences,
          createdAt: user.createdAt
        },
        kyc: kyc
          ? {
              country: kyc.country,
              provider: kyc.provider,
              idType: kyc.idType,
              idNumberMasked: kyc.idNumberMasked,
              status: kyc.status,
              verifiedAt: kyc.verifiedAt
            }
          : null,
        salaryAccount: salaryAccount
          ? {
              provider: salaryAccount.provider,
              accountName: salaryAccount.accountName,
              accountNumber: salaryAccount.accountNumber,
              bankName: salaryAccount.bankName,
              status: salaryAccount.status
            }
          : null,
        wallets: wallets.map((w) => ({
          id: String(w._id),
          name: w.name,
          category: w.category,
          targetAmount: w.targetAmount,
          deletedAt: w.deletedAt
        })),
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
        salaryPayments,
        splitExecutions,
        executionItems,
        transfers,
        transactions: txPage.items,
        notifications
      };
    }
  };
}
