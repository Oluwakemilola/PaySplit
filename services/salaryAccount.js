import { KYC_STATUSES, SALARY_ACCOUNT_STATUSES } from '../config/constants.js';
import { SalaryAccount } from '../models/SalaryAccount.js';
import { User } from '../models/User.js';
import { ApiError } from '../utils/ApiError.js';

function formatSalaryAccount(account) {
  return {
    id: String(account._id),
    provider: account.provider,
    accountName: account.accountName,
    accountNumber: account.accountNumber,
    bankName: account.bankName,
    currency: account.currency,
    status: account.status,
    failureReason: account.failureReason || null,
    nextStep: account.nextStep || null,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt
  };
}

/**
 * Responsibility: Provision and retrieve each KYC-approved user's dedicated salary collection account.
 * Inputs: Authenticated userId, request metadata, and PaymentProvider port.
 * Outputs: Normalized SalaryAccount details (idempotent on repeated provision requests).
 * Dependencies: models/SalaryAccount.js, models/User.js, providers/payment/index.js, services/audit.js.
 */
export function createSalaryAccountService({
  SalaryAccountModel = SalaryAccount,
  UserModel = User,
  paymentProvider,
  auditService
}) {
  return {
    async provisionAccount(userId, reqMeta = {}) {
      const user = await UserModel.findById(userId).lean();
      if (!user) {
        throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
      }

      // Defense in depth: enforce email verification and KYC approval inside the service too.
      if (!user.emailVerified) {
        throw ApiError.forbidden('Verify your email address before provisioning an account', 'EMAIL_NOT_VERIFIED');
      }
      if (user.kycStatus !== KYC_STATUSES.APPROVED) {
        throw ApiError.forbidden(
          'Complete identity and liveness verification before provisioning a salary account',
          'KYC_NOT_APPROVED'
        );
      }

      const existing = await SalaryAccountModel.findOne({ userId });
      if (
        existing &&
        (existing.status === SALARY_ACCOUNT_STATUSES.ACTIVE ||
          existing.status === SALARY_ACCOUNT_STATUSES.PENDING)
      ) {
        return { account: formatSalaryAccount(existing), created: false };
      }

      let customerCode = existing?.providerCustomerCode;
      if (!customerCode) {
        const customer = await paymentProvider.createCustomer({
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          phone: user.phone
        });
        customerCode = customer.providerCustomerCode;
      }

      let dva;
      try {
        dva = await paymentProvider.createCollectionAccount({ customerCode });
      } catch (err) {
        const failed = await SalaryAccountModel.findOneAndUpdate(
          { userId },
          {
            $set: {
              userId,
              provider: paymentProvider.name || 'PAYSTACK',
              providerCustomerCode: customerCode,
              status: SALARY_ACCOUNT_STATUSES.FAILED,
              failureReason: err.message,
              nextStep: 'Retry provisioning via POST /api/v1/salary-account'
            }
          },
          { upsert: true, returnDocument: 'after' }
        );
        await auditService.record({
          actorId: user._id,
          role: user.role,
          action: 'SALARY_ACCOUNT_PROVISION_FAILED',
          entity: 'SalaryAccount',
          entityId: failed._id,
          meta: { reason: err.code || err.message },
          ...reqMeta
        });
        throw err;
      }

      try {
        const account = await SalaryAccountModel.findOneAndUpdate(
          { userId },
          {
            $set: {
              userId,
              provider: dva.provider || 'PAYSTACK',
              providerCustomerCode: customerCode,
              providerAccountId: dva.providerAccountId,
              accountName: dva.accountName,
              accountNumber: dva.accountNumber,
              bankName: dva.bankName,
              bankSlug: dva.bankSlug,
              currency: dva.currency,
              status: dva.status,
              failureReason: null,
              nextStep: dva.nextStep || null
            }
          },
          { upsert: true, returnDocument: 'after', runValidators: true }
        );

        await auditService.record({
          actorId: user._id,
          role: user.role,
          action: 'SALARY_ACCOUNT_PROVISIONED',
          entity: 'SalaryAccount',
          entityId: account._id,
          meta: { status: account.status, bankName: account.bankName },
          ...reqMeta
        });

        return { account: formatSalaryAccount(account), created: !existing };
      } catch (err) {
        // Concurrent provision calls race into the unique userId index; return the winner's record.
        if (err?.code === 11000) {
          const winner = await SalaryAccountModel.findOne({ userId });
          if (winner) {
            return { account: formatSalaryAccount(winner), created: false };
          }
        }
        throw err;
      }
    },

    async getAccount(userId) {
      const account = await SalaryAccountModel.findOne({ userId }).lean();
      if (!account) {
        throw ApiError.notFound(
          'Salary account has not been provisioned yet',
          'SALARY_ACCOUNT_NOT_FOUND'
        );
      }
      return formatSalaryAccount(account);
    }
  };
}
