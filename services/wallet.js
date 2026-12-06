import mongoose from 'mongoose';
import { CURRENCY_NGN, DESTINATION_TYPES, KYC_STATUSES } from '../config/constants.js';
import { SplitRule } from '../models/SplitRule.js';
import { User } from '../models/User.js';
import { Wallet } from '../models/Wallet.js';
import { ApiError } from '../utils/ApiError.js';
import { assertPositiveKobo } from '../utils/money.js';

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

function formatWallet(wallet, balanceSummary = {}, linkedRule = null) {
  const availableBalance = balanceSummary.availableBalance ?? 0;
  const totalAllocated = balanceSummary.totalAllocated ?? 0;
  const totalMovedToSalary = balanceSummary.totalMovedToSalary ?? 0;
  const pendingAmount = balanceSummary.pendingAmount ?? 0;

  let targetProgress = null;
  if (typeof wallet.targetAmount === 'number' && wallet.targetAmount > 0) {
    const percentage = Math.min(100, Math.floor((availableBalance * 100) / wallet.targetAmount));
    targetProgress = {
      targetAmount: wallet.targetAmount,
      currentAmount: availableBalance,
      percentage
    };
  }

  return {
    id: String(wallet._id),
    name: wallet.name,
    category: wallet.category,
    targetAmount: wallet.targetAmount ?? null,
    targetProgress,
    description: wallet.description ?? null,
    currency: wallet.currency || CURRENCY_NGN,
    availableBalance,
    totalAllocated,
    totalMovedToSalary,
    pendingAmount,
    linkedRule: formatRuleSummary(linkedRule),
    createdAt: wallet.createdAt,
    updatedAt: wallet.updatedAt
  };
}

/**
 * Responsibility: Manage user savings Wallets, target progress, balance projections, and soft-delete guards.
 * Inputs: Authenticated userId, wallet payloads, pagination, and optional ledger balance resolver.
 * Outputs: Formatted wallet records with linked split rules.
 * Dependencies: models/Wallet.js, models/SplitRule.js, services/audit.js, utils/ApiError.js, utils/money.js.
 */
export function createWalletService({
  WalletModel = Wallet,
  SplitRuleModel = SplitRule,
  UserModel = User,
  ledgerService = null,
  auditService,
  getWalletSummary = async () => ({
    availableBalance: 0,
    totalAllocated: 0,
    totalMovedToSalary: 0,
    pendingAmount: 0
  }),
  hasPendingWalletActivity = async () => false
}) {
  return {
    async createWallet(userId, payload, reqMeta = {}) {
      if (payload.targetAmount !== undefined && payload.targetAmount !== null) {
        assertPositiveKobo(payload.targetAmount, 'targetAmount');
      }

      const wallet = await WalletModel.create({
        userId,
        name: payload.name.trim(),
        category: payload.category,
        targetAmount: payload.targetAmount ?? null,
        description: payload.description ? payload.description.trim() : null,
        currency: CURRENCY_NGN
      });

      await auditService.record({
        actorId: userId,
        action: 'WALLET_CREATED',
        entity: 'Wallet',
        entityId: wallet._id,
        meta: { category: wallet.category },
        ...reqMeta
      });

      return formatWallet(wallet);
    },

    async listWallets(userId, { page, limit, skip }) {
      const filter = { userId, deletedAt: null };
      const [wallets, total] = await Promise.all([
        WalletModel.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
        WalletModel.countDocuments(filter)
      ]);

      const walletIds = wallets.map((w) => w._id);
      const rules = walletIds.length
        ? await SplitRuleModel.find({
            userId,
            destinationType: DESTINATION_TYPES.WALLET,
            destinationId: { $in: walletIds },
            deletedAt: null
          }).lean()
        : [];

      const ruleByDest = new Map(rules.map((r) => [String(r.destinationId), r]));

      const items = await Promise.all(
        wallets.map(async (wallet) => {
          const summary = await getWalletSummary(userId, wallet._id);
          return formatWallet(wallet, summary, ruleByDest.get(String(wallet._id)) || null);
        })
      );

      return { items, total, page, limit };
    },

    async getWallet(userId, walletId) {
      const wallet = await WalletModel.findOne({
        _id: walletId,
        userId,
        deletedAt: null
      }).lean();

      if (!wallet) {
        throw ApiError.notFound('Wallet not found', 'WALLET_NOT_FOUND');
      }

      const [summary, linkedRule] = await Promise.all([
        getWalletSummary(userId, wallet._id),
        SplitRuleModel.findOne({
          userId,
          destinationType: DESTINATION_TYPES.WALLET,
          destinationId: wallet._id,
          deletedAt: null
        }).lean()
      ]);

      return formatWallet(wallet, summary, linkedRule);
    },

    async updateWallet(userId, walletId, updates, reqMeta = {}) {
      if (updates.targetAmount !== undefined && updates.targetAmount !== null) {
        assertPositiveKobo(updates.targetAmount, 'targetAmount');
      }

      const patch = {};
      if (updates.name !== undefined) patch.name = updates.name.trim();
      if (updates.category !== undefined) patch.category = updates.category;
      if (updates.targetAmount !== undefined) patch.targetAmount = updates.targetAmount;
      if (updates.description !== undefined) {
        patch.description = updates.description === null ? null : updates.description.trim();
      }

      const wallet = await WalletModel.findOneAndUpdate(
        { _id: walletId, userId, deletedAt: null },
        { $set: patch },
        { returnDocument: 'after', runValidators: true }
      ).lean();

      if (!wallet) {
        throw ApiError.notFound('Wallet not found', 'WALLET_NOT_FOUND');
      }

      await auditService.record({
        actorId: userId,
        action: 'WALLET_UPDATED',
        entity: 'Wallet',
        entityId: wallet._id,
        meta: { updatedFields: Object.keys(patch) },
        ...reqMeta
      });

      const [summary, linkedRule] = await Promise.all([
        getWalletSummary(userId, wallet._id),
        SplitRuleModel.findOne({
          userId,
          destinationType: DESTINATION_TYPES.WALLET,
          destinationId: wallet._id,
          deletedAt: null
        }).lean()
      ]);

      return formatWallet(wallet, summary, linkedRule);
    },

    async deleteWallet(userId, walletId, reqMeta = {}) {
      const wallet = await WalletModel.findOne({ _id: walletId, userId, deletedAt: null });
      if (!wallet) {
        throw ApiError.notFound('Wallet not found', 'WALLET_NOT_FOUND');
      }

      const [summary, hasPending] = await Promise.all([
        getWalletSummary(userId, wallet._id),
        hasPendingWalletActivity(userId, wallet._id)
      ]);

      if ((summary.availableBalance ?? 0) > 0 || (summary.pendingAmount ?? 0) > 0) {
        throw ApiError.unprocessable(
          'Cannot delete a wallet with a non-zero or pending balance',
          'WALLET_NOT_EMPTY'
        );
      }

      if (hasPending) {
        throw ApiError.unprocessable(
          'Cannot delete a wallet with pending allocations or movements',
          'WALLET_HAS_PENDING_ACTIVITY'
        );
      }

      const now = new Date();
      wallet.deletedAt = now;
      await wallet.save();

      await SplitRuleModel.updateMany(
        {
          userId,
          destinationType: DESTINATION_TYPES.WALLET,
          destinationId: wallet._id,
          deletedAt: null
        },
        { $set: { deletedAt: now, status: 'PAUSED' } }
      );

      await auditService.record({
        actorId: userId,
        action: 'WALLET_DELETED',
        entity: 'Wallet',
        entityId: wallet._id,
        ...reqMeta
      });
    },

    async moveToSalary(userId, walletId, { amount, idempotencyKey }, reqMeta = {}) {
      assertPositiveKobo(amount, 'amount');

      const user = await UserModel.findById(userId).lean();
      if (!user || !user.emailVerified) {
        throw ApiError.forbidden('Verify your email address first', 'EMAIL_NOT_VERIFIED');
      }
      if (user.kycStatus !== KYC_STATUSES.APPROVED) {
        throw ApiError.forbidden('Complete KYC verification before moving funds', 'KYC_NOT_APPROVED');
      }

      const wallet = await WalletModel.findOne({ _id: walletId, userId, deletedAt: null }).lean();
      if (!wallet) {
        throw ApiError.notFound('Wallet not found', 'WALLET_NOT_FOUND');
      }

      let journalResult;
      let updatedWalletSummary;
      let updatedUserBalances;

      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          const summary = await ledgerService.getWalletSummary(userId, wallet._id, session);
          if (summary.availableBalance < amount) {
            throw ApiError.unprocessable(
              'Requested amount exceeds available wallet balance',
              'INSUFFICIENT_WALLET_BALANCE'
            );
          }

          journalResult = await ledgerService.postWalletToSalary(
            {
              userId,
              walletId: wallet._id,
              amount,
              reference: `w2s:${wallet._id}:${idempotencyKey}`
            },
            session
          );

          updatedWalletSummary = await ledgerService.getWalletSummary(userId, wallet._id, session);
          updatedUserBalances = await ledgerService.getUserAccountBalances(userId, session);
        });
      } finally {
        await session.endSession();
      }

      await auditService.record({
        actorId: userId,
        role: user.role,
        action: 'WALLET_TO_SALARY_MOVE',
        entity: 'Wallet',
        entityId: wallet._id,
        meta: { amount, journalReference: journalResult?.journal?.reference },
        ...reqMeta
      });

      return {
        wallet: formatWallet(wallet, updatedWalletSummary),
        collectionBalance: updatedUserBalances.collectionBalance,
        amountMoved: amount
      };
    }
  };
}
