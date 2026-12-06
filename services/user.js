import { KYC_STATUSES, SALARY_ACCOUNT_STATUSES } from '../config/constants.js';
import { SalaryAccount } from '../models/SalaryAccount.js';
import { SplitRule } from '../models/SplitRule.js';
import { User } from '../models/User.js';
import { ApiError } from '../utils/ApiError.js';
import { getNextExpectedPayday } from '../utils/dates.js';

export function buildEligibility(user) {
  const kycApproved = user.kycStatus === KYC_STATUSES.APPROVED;
  const canTransact = Boolean(user.emailVerified && kycApproved);

  const blockedActions = [];
  if (!user.emailVerified) {
    blockedActions.push('COMPLETE_PROFILE', 'START_KYC');
  }
  if (!canTransact) {
    blockedActions.push(
      'PROVISION_SALARY_ACCOUNT',
      'ACTIVATE_SPLIT_RULE',
      'RUN_SPLIT',
      'BENEFICIARY_TRANSFER',
      'WALLET_TO_SALARY_MOVE'
    );
  }

  let nextStep = 'READY';
  if (!user.emailVerified) {
    nextStep = 'VERIFY_EMAIL';
  } else if (!user.country || !user.phone) {
    nextStep = 'COMPLETE_PROFILE';
  } else if (!kycApproved) {
    nextStep = 'COMPLETE_KYC';
  }

  return {
    kyc: user.kycStatus,
    canTransact,
    blockedActions,
    nextStep
  };
}

export function buildOnboarding(user, { hasSalaryAccount = false, hasSplitRule = false } = {}) {
  return {
    emailVerified: Boolean(user.emailVerified),
    profileCompleted: Boolean(user.country && user.phone),
    kycCompleted: user.kycStatus === KYC_STATUSES.APPROVED,
    salaryAccountProvisioned: hasSalaryAccount,
    hasSplitRule
  };
}

/**
 * Responsibility: Retrieve and update authenticated user profiles, onboarding checklists, and notification preferences.
 * Inputs: User ID, validated profile/preference patches, and request audit metadata.
 * Outputs: Sanitized user profile with onboarding and eligibility state.
 * Dependencies: models/User.js, services/audit.js, utils/dates.js.
 */
export function createUserService({
  UserModel = User,
  SalaryAccountModel = SalaryAccount,
  SplitRuleModel = SplitRule,
  auditService
} = {}) {
  async function formatProfile(user) {
    const [salaryAccount, ruleCount] = await Promise.all([
      SalaryAccountModel.findOne({ userId: user._id }).select('status').lean(),
      SplitRuleModel.countDocuments({ userId: user._id, deletedAt: null })
    ]);
    const hasSalaryAccount = Boolean(
      salaryAccount && salaryAccount.status === SALARY_ACCOUNT_STATUSES.ACTIVE
    );

    return {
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
      nextExpectedPayday: getNextExpectedPayday(user.expectedPayday),
      onboarding: buildOnboarding(user, { hasSalaryAccount, hasSplitRule: ruleCount > 0 }),
      eligibility: buildEligibility(user),
      createdAt: user.createdAt,
      updatedAt: user.updatedAt
    };
  }

  return {
    async getMe(userId) {
      const user = await UserModel.findById(userId).lean();
      if (!user) {
        throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
      }
      return formatProfile(user);
    },

    async updateMe(userId, updates, reqMeta = {}) {
      const allowedFields = ['country', 'phone', 'employerName', 'monthlySalary', 'expectedPayday'];
      const patch = {};
      for (const field of allowedFields) {
        if (updates[field] !== undefined) {
          patch[field] = updates[field];
        }
      }

      const user = await UserModel.findByIdAndUpdate(
        userId,
        { $set: patch },
        { returnDocument: 'after', runValidators: true }
      ).lean();

      if (!user) {
        throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
      }

      await auditService.record({
        actorId: user._id,
        role: user.role,
        action: 'USER_PROFILE_UPDATED',
        entity: 'User',
        entityId: user._id,
        meta: { updatedFields: Object.keys(patch) },
        ...reqMeta
      });

      return formatProfile(user);
    },

    async getNotificationPreferences(userId) {
      const user = await UserModel.findById(userId).select('notificationPreferences').lean();
      if (!user) {
        throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
      }
      return user.notificationPreferences;
    },

    async updateNotificationPreferences(userId, prefs, reqMeta = {}) {
      const patch = {};
      for (const key of ['emailSplits', 'emailReceipts', 'emailReminders', 'emailMonthlySummary']) {
        if (prefs[key] !== undefined) {
          patch[`notificationPreferences.${key}`] = prefs[key];
        }
      }

      const user = await UserModel.findByIdAndUpdate(
        userId,
        { $set: patch },
        { returnDocument: 'after', runValidators: true }
      )
        .select('role notificationPreferences')
        .lean();

      if (!user) {
        throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
      }

      await auditService.record({
        actorId: userId,
        role: user.role,
        action: 'NOTIFICATION_PREFS_UPDATED',
        entity: 'User',
        entityId: userId,
        meta: { updatedFields: Object.keys(prefs) },
        ...reqMeta
      });

      return user.notificationPreferences;
    }
  };
}
