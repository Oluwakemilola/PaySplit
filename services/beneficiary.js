import { CURRENCY_NGN, DESTINATION_TYPES } from '../config/constants.js';
import { Beneficiary } from '../models/Beneficiary.js';
import { SplitRule } from '../models/SplitRule.js';
import { ApiError } from '../utils/ApiError.js';
import { encryptSensitive, maskLast4 } from '../utils/crypto.js';

function formatRuleSummary(rule) {
  if (!rule) {
    return null;
  }
  return {
    id: String(rule._id),
    name: rule.name,
    allocationType: rule.allocationType,
    value: rule.value,
    priority: rule.priority,
    status: rule.status
  };
}

function formatBeneficiary(beneficiary, linkedRule = null, recentTransfers = undefined) {
  const result = {
    id: String(beneficiary._id),
    name: beneficiary.name,
    category: beneficiary.category,
    bankCode: beneficiary.bankCode,
    bankName: beneficiary.bankName,
    accountNumberMasked: beneficiary.accountNumberMasked,
    accountName: beneficiary.accountName,
    narration: beneficiary.narration ?? null,
    currency: beneficiary.currency || CURRENCY_NGN,
    linkedRule: formatRuleSummary(linkedRule),
    createdAt: beneficiary.createdAt,
    updatedAt: beneficiary.updatedAt
  };
  if (recentTransfers !== undefined) {
    result.recentTransfers = recentTransfers;
  }
  return result;
}

/**
 * Responsibility: Manage external payout Beneficiaries, bank lookups, account resolution, and encrypted storage.
 * Inputs: Authenticated userId, beneficiary details, PaymentProvider port, and encryption key.
 * Outputs: Masked beneficiary profiles with linked rules and recent transfers (never exposes raw account numbers in lists).
 * Dependencies: models/Beneficiary.js, models/SplitRule.js, providers/payment/index.js, services/audit.js, utils/crypto.js.
 */
export function createBeneficiaryService({
  BeneficiaryModel = Beneficiary,
  SplitRuleModel = SplitRule,
  paymentProvider,
  auditService,
  env,
  getRecentTransfers = async () => [],
  hasPendingBeneficiaryTransfers = async () => false
}) {
  return {
    async listBanks({ country = 'nigeria' } = {}) {
      return paymentProvider.listBanks({ country });
    },

    async resolveAccount({ accountNumber, bankCode }) {
      return paymentProvider.resolveAccount({ accountNumber, bankCode });
    },

    async createBeneficiary(userId, payload, reqMeta = {}) {
      const resolved = await paymentProvider.resolveAccount({
        accountNumber: payload.accountNumber,
        bankCode: payload.bankCode
      });

      const encrypted = encryptSensitive(payload.accountNumber, env.ENCRYPTION_KEY);
      const masked = maskLast4(payload.accountNumber);

      const beneficiary = await BeneficiaryModel.create({
        userId,
        name: payload.name.trim(),
        category: payload.category,
        bankCode: payload.bankCode.trim(),
        bankName: payload.bankName.trim(),
        accountNumberEncrypted: encrypted,
        accountNumberMasked: masked,
        accountName: resolved.accountName || payload.name.trim(),
        narration: payload.narration ? payload.narration.trim() : null,
        currency: CURRENCY_NGN
      });

      await auditService.record({
        actorId: userId,
        action: 'BENEFICIARY_CREATED',
        entity: 'Beneficiary',
        entityId: beneficiary._id,
        meta: {
          category: beneficiary.category,
          bankCode: beneficiary.bankCode,
          accountNumberMasked: masked
        },
        ...reqMeta
      });

      return formatBeneficiary(beneficiary);
    },

    async listBeneficiaries(userId, { page, limit, skip }) {
      const filter = { userId, deletedAt: null };
      const [beneficiaries, total] = await Promise.all([
        BeneficiaryModel.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
        BeneficiaryModel.countDocuments(filter)
      ]);

      const ids = beneficiaries.map((b) => b._id);
      const rules = ids.length
        ? await SplitRuleModel.find({
            userId,
            destinationType: DESTINATION_TYPES.BENEFICIARY,
            destinationId: { $in: ids },
            deletedAt: null
          }).lean()
        : [];
      const ruleByDest = new Map(rules.map((r) => [String(r.destinationId), r]));

      return {
        items: beneficiaries.map((b) => formatBeneficiary(b, ruleByDest.get(String(b._id)) || null)),
        total,
        page,
        limit
      };
    },

    async getBeneficiary(userId, beneficiaryId) {
      const beneficiary = await BeneficiaryModel.findOne({
        _id: beneficiaryId,
        userId,
        deletedAt: null
      }).lean();

      if (!beneficiary) {
        throw ApiError.notFound('Beneficiary not found', 'BENEFICIARY_NOT_FOUND');
      }

      const [linkedRule, recentTransfers] = await Promise.all([
        SplitRuleModel.findOne({
          userId,
          destinationType: DESTINATION_TYPES.BENEFICIARY,
          destinationId: beneficiary._id,
          deletedAt: null
        }).lean(),
        getRecentTransfers(userId, beneficiary._id)
      ]);

      return formatBeneficiary(beneficiary, linkedRule, recentTransfers);
    },

    async updateBeneficiary(userId, beneficiaryId, updates, reqMeta = {}) {
      const existing = await BeneficiaryModel.findOne({
        _id: beneficiaryId,
        userId,
        deletedAt: null
      });
      if (!existing) {
        throw ApiError.notFound('Beneficiary not found', 'BENEFICIARY_NOT_FOUND');
      }

      const patch = {};
      if (updates.name !== undefined) patch.name = updates.name.trim();
      if (updates.category !== undefined) patch.category = updates.category;
      if (updates.narration !== undefined) {
        patch.narration = updates.narration === null ? null : updates.narration.trim();
      }
      if (updates.bankName !== undefined) patch.bankName = updates.bankName.trim();

      const bankChanged =
        updates.bankCode !== undefined && updates.bankCode.trim() !== existing.bankCode;
      const accountChanged = updates.accountNumber !== undefined;

      if (bankChanged && !accountChanged) {
        throw ApiError.badRequest(
          'accountNumber is required when changing bankCode',
          'ACCOUNT_NUMBER_REQUIRED'
        );
      }

      if (accountChanged) {
        const nextBankCode = (updates.bankCode || existing.bankCode).trim();
        const resolved = await paymentProvider.resolveAccount({
          accountNumber: updates.accountNumber,
          bankCode: nextBankCode
        });
        patch.bankCode = nextBankCode;
        patch.accountNumberEncrypted = encryptSensitive(updates.accountNumber, env.ENCRYPTION_KEY);
        patch.accountNumberMasked = maskLast4(updates.accountNumber);
        patch.accountName = resolved.accountName || existing.accountName;
        // Clear cached provider recipient so the next transfer creates one for the new bank details.
        patch.providerRecipientCode = null;
      }

      const updated = await BeneficiaryModel.findOneAndUpdate(
        { _id: beneficiaryId, userId, deletedAt: null },
        { $set: patch },
        { returnDocument: 'after', runValidators: true }
      ).lean();

      await auditService.record({
        actorId: userId,
        action: 'BENEFICIARY_UPDATED',
        entity: 'Beneficiary',
        entityId: updated._id,
        meta: {
          updatedFields: Object.keys(patch).filter((f) => f !== 'accountNumberEncrypted')
        },
        ...reqMeta
      });

      const linkedRule = await SplitRuleModel.findOne({
        userId,
        destinationType: DESTINATION_TYPES.BENEFICIARY,
        destinationId: updated._id,
        deletedAt: null
      }).lean();

      return formatBeneficiary(updated, linkedRule);
    },

    async deleteBeneficiary(userId, beneficiaryId, reqMeta = {}) {
      const beneficiary = await BeneficiaryModel.findOne({
        _id: beneficiaryId,
        userId,
        deletedAt: null
      });
      if (!beneficiary) {
        throw ApiError.notFound('Beneficiary not found', 'BENEFICIARY_NOT_FOUND');
      }

      const hasPending = await hasPendingBeneficiaryTransfers(userId, beneficiary._id);
      if (hasPending) {
        throw ApiError.unprocessable(
          'Cannot delete a beneficiary with pending transfers',
          'BENEFICIARY_HAS_PENDING_TRANSFERS'
        );
      }

      const now = new Date();
      beneficiary.deletedAt = now;
      await beneficiary.save();

      await SplitRuleModel.updateMany(
        {
          userId,
          destinationType: DESTINATION_TYPES.BENEFICIARY,
          destinationId: beneficiary._id,
          deletedAt: null
        },
        { $set: { deletedAt: now, status: 'PAUSED' } }
      );

      await auditService.record({
        actorId: userId,
        action: 'BENEFICIARY_DELETED',
        entity: 'Beneficiary',
        entityId: beneficiary._id,
        ...reqMeta
      });
    }
  };
}
