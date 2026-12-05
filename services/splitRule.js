import {
  ALLOCATION_TYPES,
  DESTINATION_TYPES,
  KYC_STATUSES,
  LIMITS,
  SPLIT_RULE_STATUSES
} from '../config/constants.js';
import { Beneficiary } from '../models/Beneficiary.js';
import { SplitRule } from '../models/SplitRule.js';
import { User } from '../models/User.js';
import { Wallet } from '../models/Wallet.js';
import { ApiError } from '../utils/ApiError.js';
import { add, assertPositiveKobo, percentOf } from '../utils/money.js';

function validateAllocationValue(allocationType, value) {
  if (allocationType === ALLOCATION_TYPES.FIXED) {
    try {
      assertPositiveKobo(value, 'value');
    } catch (err) {
      throw ApiError.badRequest(err.message, 'INVALID_ALLOCATION_VALUE');
    }
    return;
  }

  if (
    allocationType === ALLOCATION_TYPES.PERCENTAGE &&
    (!Number.isSafeInteger(value) || value < 1 || value > LIMITS.BPS_TOTAL)
  ) {
    throw ApiError.badRequest(
      `Percentage value must be integer basis points between 1 and ${LIMITS.BPS_TOTAL}`,
      'INVALID_ALLOCATION_VALUE'
    );
  }
}

function formatRule(rule, destinationName = null) {
  return {
    id: String(rule._id),
    name: rule.name,
    destinationType: rule.destinationType,
    destinationId: String(rule.destinationId),
    destinationName,
    allocationType: rule.allocationType,
    value: rule.value,
    priority: rule.priority,
    status: rule.status,
    createdAt: rule.createdAt,
    updatedAt: rule.updatedAt
  };
}

/**
 * Responsibility: Manage split rule lifecycle, one-rule-per-destination uniqueness, percentage cap, and warnings.
 * Inputs: Authenticated userId, rule payloads, and status transitions (activate, pause, resume, delete).
 * Outputs: Formatted SplitRule records plus non-blocking salary warnings.
 * Dependencies: models/SplitRule.js, models/Wallet.js, models/Beneficiary.js, models/User.js, services/audit.js, utils/money.js.
 */
export function createSplitRuleService({
  SplitRuleModel = SplitRule,
  WalletModel = Wallet,
  BeneficiaryModel = Beneficiary,
  UserModel = User,
  auditService
}) {
  async function assertDestinationOwned(userId, destinationType, destinationId) {
    const Model = destinationType === DESTINATION_TYPES.WALLET ? WalletModel : BeneficiaryModel;
    const dest = await Model.findOne({ _id: destinationId, userId, deletedAt: null }).lean();
    if (!dest) {
      throw ApiError.notFound('Destination not found', 'DESTINATION_NOT_FOUND');
    }
    return dest;
  }

  async function computeWarnings(user, rulesToEvaluate) {
    const warnings = [];
    if (typeof user?.monthlySalary !== 'number' || user.monthlySalary <= 0) {
      return warnings;
    }

    let estimatedTotal = 0;
    for (const rule of rulesToEvaluate) {
      const slice =
        rule.allocationType === ALLOCATION_TYPES.FIXED
          ? rule.value
          : percentOf(user.monthlySalary, rule.value);
      estimatedTotal = add(estimatedTotal, slice);
    }

    if (estimatedTotal > user.monthlySalary) {
      warnings.push({
        code: 'EXCEEDS_DECLARED_SALARY',
        message: 'Combined active rule allocations exceed your declared monthlySalary estimate'
      });
    }
    return warnings;
  }

  async function assertPercentageCap(userId, candidateRule) {
    const otherActive = await SplitRuleModel.find({
      userId,
      status: SPLIT_RULE_STATUSES.ACTIVE,
      deletedAt: null,
      _id: { $ne: candidateRule._id }
    }).lean();

    const combined = [...otherActive, candidateRule];
    const totalBps = combined
      .filter((r) => r.allocationType === ALLOCATION_TYPES.PERCENTAGE)
      .reduce((sum, r) => sum + r.value, 0);

    if (totalBps > LIMITS.BPS_TOTAL) {
      throw ApiError.unprocessable(
        `Total active percentage rules (${totalBps} bp) cannot exceed ${LIMITS.BPS_TOTAL} bp (100%)`,
        'PERCENTAGE_LIMIT_EXCEEDED',
        { totalBasisPoints: totalBps, maxBasisPoints: LIMITS.BPS_TOTAL }
      );
    }

    return combined;
  }

  async function assertKycApprovedForActivation(userId) {
    const user = await UserModel.findById(userId).lean();
    if (!user) {
      throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
    }
    if (!user.emailVerified) {
      throw ApiError.forbidden('Verify your email address first', 'EMAIL_NOT_VERIFIED');
    }
    if (user.kycStatus !== KYC_STATUSES.APPROVED) {
      throw ApiError.forbidden(
        'Complete KYC verification before activating split rules',
        'KYC_NOT_APPROVED'
      );
    }
    return user;
  }

  return {
    async createRule(userId, payload, reqMeta = {}) {
      const user = await UserModel.findById(userId).lean();
      if (!user) {
        throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
      }
      if (!user.emailVerified) {
        throw ApiError.forbidden('Verify your email address first', 'EMAIL_NOT_VERIFIED');
      }

      validateAllocationValue(payload.allocationType, payload.value);
      const dest = await assertDestinationOwned(
        userId,
        payload.destinationType,
        payload.destinationId
      );

      const existing = await SplitRuleModel.findOne({
        userId,
        destinationType: payload.destinationType,
        destinationId: payload.destinationId,
        deletedAt: null
      }).lean();

      if (existing) {
        throw ApiError.conflict(
          'A split rule already exists for this destination; reconfigure the existing rule instead',
          'RULE_ALREADY_EXISTS',
          { existingRuleId: String(existing._id) }
        );
      }

      let rule;
      try {
        rule = await SplitRuleModel.create({
          userId,
          name: payload.name.trim(),
          destinationType: payload.destinationType,
          destinationId: payload.destinationId,
          allocationType: payload.allocationType,
          value: payload.value,
          priority: payload.priority,
          status: SPLIT_RULE_STATUSES.DRAFT
        });
      } catch (err) {
        // Concurrent creates hit the partial unique index; surface the winning rule ID in 409.
        if (err?.code === 11000) {
          const winner = await SplitRuleModel.findOne({
            userId,
            destinationType: payload.destinationType,
            destinationId: payload.destinationId,
            deletedAt: null
          }).lean();
          throw ApiError.conflict(
            'A split rule already exists for this destination; reconfigure the existing rule instead',
            'RULE_ALREADY_EXISTS',
            { existingRuleId: winner ? String(winner._id) : null }
          );
        }
        throw err;
      }

      const activeRules = await SplitRuleModel.find({
        userId,
        status: SPLIT_RULE_STATUSES.ACTIVE,
        deletedAt: null
      }).lean();
      const warnings = await computeWarnings(user, [...activeRules, rule]);

      await auditService.record({
        actorId: userId,
        action: 'SPLIT_RULE_CREATED',
        entity: 'SplitRule',
        entityId: rule._id,
        meta: {
          destinationType: rule.destinationType,
          allocationType: rule.allocationType,
          priority: rule.priority
        },
        ...reqMeta
      });

      return { rule: formatRule(rule, dest.name), warnings };
    },

    async listRules(userId, { status, page, limit, skip }) {
      const filter = { userId, deletedAt: null };
      if (status) {
        filter.status = status;
      }

      const [rules, total] = await Promise.all([
        SplitRuleModel.find(filter)
          .sort({ priority: 1, createdAt: 1 })
          .skip(skip)
          .limit(limit)
          .lean(),
        SplitRuleModel.countDocuments(filter)
      ]);

      const walletIds = rules
        .filter((r) => r.destinationType === DESTINATION_TYPES.WALLET)
        .map((r) => r.destinationId);
      const benIds = rules
        .filter((r) => r.destinationType === DESTINATION_TYPES.BENEFICIARY)
        .map((r) => r.destinationId);

      const [wallets, beneficiaries] = await Promise.all([
        walletIds.length ? WalletModel.find({ _id: { $in: walletIds } }).select('name').lean() : [],
        benIds.length ? BeneficiaryModel.find({ _id: { $in: benIds } }).select('name').lean() : []
      ]);

      const destNames = new Map([
        ...wallets.map((w) => [String(w._id), w.name]),
        ...beneficiaries.map((b) => [String(b._id), b.name])
      ]);

      return {
        items: rules.map((r) => formatRule(r, destNames.get(String(r.destinationId)) || null)),
        total,
        page,
        limit
      };
    },

    async getRule(userId, ruleId) {
      const rule = await SplitRuleModel.findOne({ _id: ruleId, userId, deletedAt: null }).lean();
      if (!rule) {
        throw ApiError.notFound('Split rule not found', 'SPLIT_RULE_NOT_FOUND');
      }

      const Model = rule.destinationType === DESTINATION_TYPES.WALLET ? WalletModel : BeneficiaryModel;
      const dest = await Model.findOne({ _id: rule.destinationId, userId }).select('name').lean();
      return formatRule(rule, dest?.name || null);
    },

    async updateRule(userId, ruleId, updates, reqMeta = {}) {
      const rule = await SplitRuleModel.findOne({ _id: ruleId, userId, deletedAt: null });
      if (!rule) {
        throw ApiError.notFound('Split rule not found', 'SPLIT_RULE_NOT_FOUND');
      }

      const nextAllocationType = updates.allocationType ?? rule.allocationType;
      const nextValue = updates.value ?? rule.value;
      validateAllocationValue(nextAllocationType, nextValue);

      const user = await UserModel.findById(userId).lean();
      const candidate = {
        _id: rule._id,
        allocationType: nextAllocationType,
        value: nextValue
      };

      let warnings = [];
      if (rule.status === SPLIT_RULE_STATUSES.ACTIVE) {
        await assertKycApprovedForActivation(userId);
        const combined = await assertPercentageCap(userId, candidate);
        warnings = await computeWarnings(user, combined);
      }

      if (updates.name !== undefined) rule.name = updates.name.trim();
      if (updates.allocationType !== undefined) rule.allocationType = updates.allocationType;
      if (updates.value !== undefined) rule.value = updates.value;
      if (updates.priority !== undefined) rule.priority = updates.priority;
      await rule.save();

      await auditService.record({
        actorId: userId,
        action: 'SPLIT_RULE_UPDATED',
        entity: 'SplitRule',
        entityId: rule._id,
        meta: { updatedFields: Object.keys(updates) },
        ...reqMeta
      });

      const dest = await assertDestinationOwned(userId, rule.destinationType, rule.destinationId).catch(
        () => null
      );
      return { rule: formatRule(rule, dest?.name || null), warnings };
    },

    async activateRule(userId, ruleId, reqMeta = {}, actionName = 'SPLIT_RULE_ACTIVATED') {
      const user = await assertKycApprovedForActivation(userId);
      const rule = await SplitRuleModel.findOne({ _id: ruleId, userId, deletedAt: null });
      if (!rule) {
        throw ApiError.notFound('Split rule not found', 'SPLIT_RULE_NOT_FOUND');
      }

      const dest = await assertDestinationOwned(userId, rule.destinationType, rule.destinationId);
      const combined = await assertPercentageCap(userId, rule);
      const warnings = await computeWarnings(user, combined);

      rule.status = SPLIT_RULE_STATUSES.ACTIVE;
      await rule.save();

      await auditService.record({
        actorId: userId,
        action: actionName,
        entity: 'SplitRule',
        entityId: rule._id,
        meta: { status: rule.status },
        ...reqMeta
      });

      return { rule: formatRule(rule, dest.name), warnings };
    },

    async pauseRule(userId, ruleId, reqMeta = {}) {
      const rule = await SplitRuleModel.findOne({ _id: ruleId, userId, deletedAt: null });
      if (!rule) {
        throw ApiError.notFound('Split rule not found', 'SPLIT_RULE_NOT_FOUND');
      }

      rule.status = SPLIT_RULE_STATUSES.PAUSED;
      await rule.save();

      await auditService.record({
        actorId: userId,
        action: 'SPLIT_RULE_PAUSED',
        entity: 'SplitRule',
        entityId: rule._id,
        ...reqMeta
      });

      return formatRule(rule);
    },

    async resumeRule(userId, ruleId, reqMeta = {}) {
      return this.activateRule(userId, ruleId, reqMeta, 'SPLIT_RULE_RESUMED');
    },

    async deleteRule(userId, ruleId, reqMeta = {}) {
      const rule = await SplitRuleModel.findOne({ _id: ruleId, userId, deletedAt: null });
      if (!rule) {
        throw ApiError.notFound('Split rule not found', 'SPLIT_RULE_NOT_FOUND');
      }

      rule.deletedAt = new Date();
      rule.status = SPLIT_RULE_STATUSES.PAUSED;
      await rule.save();

      await auditService.record({
        actorId: userId,
        action: 'SPLIT_RULE_DELETED',
        entity: 'SplitRule',
        entityId: rule._id,
        ...reqMeta
      });
    }
  };
}
