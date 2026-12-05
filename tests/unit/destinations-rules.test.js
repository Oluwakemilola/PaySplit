import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import {
  ALLOCATION_TYPES,
  DESTINATION_TYPES,
  KYC_STATUSES,
  SPLIT_RULE_STATUSES
} from '../../config/constants.js';
import { createPaystackAdapter } from '../../providers/payment/paystack.adapter.js';
import { createBeneficiaryService } from '../../services/beneficiary.js';
import { createSplitRuleService } from '../../services/splitRule.js';
import { createWalletService } from '../../services/wallet.js';
import { decryptSensitive } from '../../utils/crypto.js';
import { buildTestEnv } from '../helpers/testApp.js';

function makeStore() {
  const wallets = [];
  const beneficiaries = [];
  const rules = [];
  const users = new Map();
  const audits = [];

  function wrapQuery(doc) {
    return {
      select() {
        return this;
      },
      lean: async () => (doc ? { ...doc } : null),
      then: (resolve, reject) => Promise.resolve(doc).then(resolve, reject)
    };
  }

  function wrapListQuery(items) {
    let sorted = [...items];
    return {
      sort(spec) {
        if (spec.priority === 1) {
          sorted.sort((a, b) => a.priority - b.priority || a.createdAt - b.createdAt);
        } else if (spec.createdAt === -1) {
          sorted.sort((a, b) => b.createdAt - a.createdAt);
        }
        return this;
      },
      skip(n) {
        sorted = sorted.slice(n);
        return this;
      },
      limit(n) {
        sorted = sorted.slice(0, n);
        return this;
      },
      select() {
        return this;
      },
      lean: async () => sorted.map((d) => ({ ...d })),
      then: (resolve, reject) => Promise.resolve(sorted).then(resolve, reject)
    };
  }

  function attachSave(collection, doc) {
    return Object.assign(doc, {
      async save() {
        const idx = collection.findIndex((item) => item._id === this._id);
        if (idx >= 0) {
          collection[idx] = { ...this };
        }
        return this;
      }
    });
  }

  const WalletModel = {
    async create(data) {
      const doc = { _id: crypto.randomUUID(), deletedAt: null, createdAt: new Date(), updatedAt: new Date(), ...data };
      wallets.push(doc);
      return attachSave(wallets, { ...doc });
    },
    find(filter) {
      const matched = wallets.filter(
        (w) =>
          (!filter.userId || w.userId === filter.userId) &&
          (filter.deletedAt === null ? w.deletedAt === null : true) &&
          (!filter._id?.$in || filter._id.$in.includes(w._id))
      );
      return wrapListQuery(matched);
    },
    findOne(filter) {
      const found = wallets.find(
        (w) =>
          (!filter._id || w._id === filter._id) &&
          (!filter.userId || w.userId === filter.userId) &&
          (filter.deletedAt === null ? w.deletedAt === null : true)
      );
      return wrapQuery(found ? attachSave(wallets, { ...found }) : null);
    },
    async countDocuments(filter) {
      return wallets.filter(
        (w) => w.userId === filter.userId && (filter.deletedAt === null ? w.deletedAt === null : true)
      ).length;
    },
    findOneAndUpdate(filter, update) {
      const idx = wallets.findIndex(
        (w) => w._id === filter._id && w.userId === filter.userId && w.deletedAt === null
      );
      if (idx < 0) return wrapQuery(null);
      wallets[idx] = { ...wallets[idx], ...update.$set, updatedAt: new Date() };
      return wrapQuery({ ...wallets[idx] });
    }
  };

  const BeneficiaryModel = {
    async create(data) {
      const doc = {
        _id: crypto.randomUUID(),
        deletedAt: null,
        providerRecipientCode: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data
      };
      beneficiaries.push(doc);
      return attachSave(beneficiaries, { ...doc });
    },
    find(filter) {
      const matched = beneficiaries.filter(
        (b) =>
          (!filter.userId || b.userId === filter.userId) &&
          (filter.deletedAt === null ? b.deletedAt === null : true) &&
          (!filter._id?.$in || filter._id.$in.includes(b._id))
      );
      return wrapListQuery(matched);
    },
    findOne(filter) {
      const found = beneficiaries.find(
        (b) =>
          (!filter._id || b._id === filter._id) &&
          (!filter.userId || b.userId === filter.userId) &&
          (filter.deletedAt === null ? b.deletedAt === null : true)
      );
      return wrapQuery(found ? attachSave(beneficiaries, { ...found }) : null);
    },
    async countDocuments(filter) {
      return beneficiaries.filter(
        (b) => b.userId === filter.userId && (filter.deletedAt === null ? b.deletedAt === null : true)
      ).length;
    },
    findOneAndUpdate(filter, update) {
      const idx = beneficiaries.findIndex(
        (b) => b._id === filter._id && b.userId === filter.userId && b.deletedAt === null
      );
      if (idx < 0) return wrapQuery(null);
      beneficiaries[idx] = { ...beneficiaries[idx], ...update.$set, updatedAt: new Date() };
      return wrapQuery({ ...beneficiaries[idx] });
    }
  };

  const SplitRuleModel = {
    async create(data) {
      const dup = rules.find(
        (r) =>
          r.userId === data.userId &&
          r.destinationType === data.destinationType &&
          r.destinationId === data.destinationId &&
          r.deletedAt === null
      );
      if (dup) {
        const err = new Error('duplicate rule');
        err.code = 11000;
        throw err;
      }
      const doc = {
        _id: crypto.randomUUID(),
        deletedAt: null,
        createdAt: new Date(Date.now() + rules.length),
        updatedAt: new Date(),
        ...data
      };
      rules.push(doc);
      return attachSave(rules, { ...doc });
    },
    find(filter) {
      const matched = rules.filter((r) => {
        if (filter.userId && r.userId !== filter.userId) return false;
        if (filter.status && r.status !== filter.status) return false;
        if (filter.deletedAt === null && r.deletedAt !== null) return false;
        if (filter.destinationType && r.destinationType !== filter.destinationType) return false;
        if (filter.destinationId?.$in && !filter.destinationId.$in.includes(r.destinationId)) return false;
        if (filter._id?.$ne && r._id === filter._id.$ne) return false;
        return true;
      });
      return wrapListQuery(matched);
    },
    findOne(filter) {
      const found = rules.find((r) => {
        if (filter._id && r._id !== filter._id) return false;
        if (filter.userId && r.userId !== filter.userId) return false;
        if (filter.destinationType && r.destinationType !== filter.destinationType) return false;
        if (filter.destinationId && r.destinationId !== filter.destinationId) return false;
        if (filter.deletedAt === null && r.deletedAt !== null) return false;
        return true;
      });
      return wrapQuery(found ? attachSave(rules, { ...found }) : null);
    },
    async countDocuments(filter) {
      return rules.filter(
        (r) =>
          r.userId === filter.userId &&
          (filter.status ? r.status === filter.status : true) &&
          (filter.deletedAt === null ? r.deletedAt === null : true)
      ).length;
    },
    async updateMany(filter, update) {
      for (const r of rules) {
        if (
          r.userId === filter.userId &&
          r.destinationType === filter.destinationType &&
          r.destinationId === filter.destinationId &&
          r.deletedAt === null
        ) {
          Object.assign(r, update.$set);
        }
      }
    }
  };

  const UserModel = {
    findById(id) {
      return wrapQuery(users.get(id) || null);
    }
  };

  return { wallets, beneficiaries, rules, users, audits, WalletModel, BeneficiaryModel, SplitRuleModel, UserModel };
}

describe('Phase 4: Wallets, Beneficiaries, and SplitRules', () => {
  it('Paystack adapter lists banks and handles invalid account resolution with 422', async () => {
    const env = buildTestEnv();
    const mockFetch = async (url) => {
      if (url.includes('/bank?country=')) {
        return new Response(
          JSON.stringify({ status: true, data: [{ name: 'GTBank', code: '058', active: true }] }),
          { status: 200 }
        );
      }
      if (url.includes('account_number=0001234567')) {
        return new Response(
          JSON.stringify({ status: true, data: { account_number: '0001234567', account_name: 'ADA OBI' } }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ status: false, message: 'Could not resolve account' }), {
        status: 422
      });
    };

    const paystack = createPaystackAdapter(env, mockFetch);
    const banks = await paystack.listBanks();
    assert.equal(banks[0].code, '058');

    const ok = await paystack.resolveAccount({ accountNumber: '0001234567', bankCode: '058' });
    assert.equal(ok.accountName, 'ADA OBI');

    await assert.rejects(() => paystack.resolveAccount({ accountNumber: '9999999999', bankCode: '058' }), {
      statusCode: 422,
      code: 'INVALID_BANK_ACCOUNT'
    });
  });

  it('enforces wallet delete protection, beneficiary encryption/masking, 409 one-rule-per-dest, and cross-user 404', async () => {
    const env = buildTestEnv();
    const store = makeStore();
    store.users.set('user-a', {
      _id: 'user-a',
      emailVerified: true,
      kycStatus: KYC_STATUSES.APPROVED,
      monthlySalary: 60_000_000
    });
    store.users.set('user-b', {
      _id: 'user-b',
      emailVerified: true,
      kycStatus: KYC_STATUSES.NOT_STARTED,
      monthlySalary: 50_000_000
    });

    const auditService = { record: async (entry) => store.audits.push(entry) };
    const paymentProvider = {
      async listBanks() {
        return [{ name: 'GTBank', code: '058' }];
      },
      async resolveAccount({ accountNumber, bankCode }) {
        return { accountNumber, accountName: 'MAMA ADA', bankCode };
      }
    };

    let walletBalance = 0;
    const walletService = createWalletService({
      WalletModel: store.WalletModel,
      SplitRuleModel: store.SplitRuleModel,
      auditService,
      getWalletSummary: async () => ({ availableBalance: walletBalance })
    });
    const beneficiaryService = createBeneficiaryService({
      BeneficiaryModel: store.BeneficiaryModel,
      SplitRuleModel: store.SplitRuleModel,
      paymentProvider,
      auditService,
      env
    });
    const splitRuleService = createSplitRuleService({
      SplitRuleModel: store.SplitRuleModel,
      WalletModel: store.WalletModel,
      BeneficiaryModel: store.BeneficiaryModel,
      UserModel: store.UserModel,
      auditService
    });

    const wallet = await walletService.createWallet('user-a', {
      name: 'Emergency Fund',
      category: 'EMERGENCY',
      targetAmount: 100_000_000
    });
    const beneficiary = await beneficiaryService.createBeneficiary('user-a', {
      name: 'Mum',
      category: 'FAMILY',
      bankCode: '058',
      bankName: 'GTBank',
      accountNumber: '0123456789'
    });

    // Account number is masked in API output and encrypted at rest.
    assert.equal(beneficiary.accountNumberMasked, '******6789');
    assert.equal(JSON.stringify(beneficiary).includes('0123456789'), false);
    assert.equal(decryptSensitive(store.beneficiaries[0].accountNumberEncrypted, env.ENCRYPTION_KEY), '0123456789');

    // Cross-user access returns 404 on every resource.
    await assert.rejects(() => walletService.getWallet('user-b', wallet.id), { statusCode: 404 });
    await assert.rejects(() => beneficiaryService.getBeneficiary('user-b', beneficiary.id), { statusCode: 404 });

    // Create rule for wallet -> second rule for same wallet returns 409 with existingRuleId.
    const rule1 = await splitRuleService.createRule('user-a', {
      name: 'Emergency 60%',
      destinationType: DESTINATION_TYPES.WALLET,
      destinationId: wallet.id,
      allocationType: ALLOCATION_TYPES.PERCENTAGE,
      value: 6000,
      priority: 1
    });
    await assert.rejects(
      () =>
        splitRuleService.createRule('user-a', {
          name: 'Second Rule',
          destinationType: DESTINATION_TYPES.WALLET,
          destinationId: wallet.id,
          allocationType: ALLOCATION_TYPES.FIXED,
          value: 5_000_000,
          priority: 2
        }),
      (err) => err.statusCode === 409 && err.details?.existingRuleId === rule1.rule.id
    );

    // Cross-user rule access returns 404.
    await assert.rejects(() => splitRuleService.getRule('user-b', rule1.rule.id), { statusCode: 404 });

    // Activate rule1 (6000 bp) -> succeeds; rule2 (5000 bp) -> 11000 bp > 10000 bp -> 422!
    await splitRuleService.activateRule('user-a', rule1.rule.id);
    const rule2 = await splitRuleService.createRule('user-a', {
      name: 'Mum 50%',
      destinationType: DESTINATION_TYPES.BENEFICIARY,
      destinationId: beneficiary.id,
      allocationType: ALLOCATION_TYPES.PERCENTAGE,
      value: 5000,
      priority: 2
    });
    await assert.rejects(() => splitRuleService.activateRule('user-a', rule2.rule.id), {
      statusCode: 422,
      code: 'PERCENTAGE_LIMIT_EXCEEDED'
    });

    // Reduce rule2 to 4000 bp (total 10000 bp) -> activates cleanly; add fixed rule warning on salary.
    await splitRuleService.updateRule('user-a', rule2.rule.id, { value: 4000 });
    const activated2 = await splitRuleService.activateRule('user-a', rule2.rule.id);
    assert.equal(activated2.rule.status, SPLIT_RULE_STATUSES.ACTIVE);

    // Wallet detail includes linkedRule.
    const walletDetail = await walletService.getWallet('user-a', wallet.id);
    assert.equal(walletDetail.linkedRule.id, rule1.rule.id);

    // Deleting a rule keeps history (soft delete) and allows creating a new rule for that destination.
    await splitRuleService.deleteRule('user-a', rule1.rule.id);
    assert.equal(store.rules.length, 2);
    assert.ok(store.rules[0].deletedAt);
    const replacement = await splitRuleService.createRule('user-a', {
      name: 'Emergency Fixed',
      destinationType: DESTINATION_TYPES.WALLET,
      destinationId: wallet.id,
      allocationType: ALLOCATION_TYPES.FIXED,
      value: 70_000_000,
      priority: 1
    });
    assert.ok(replacement.warnings.some((w) => w.code === 'EXCEEDS_DECLARED_SALARY'));

    // Unverified KYC user cannot activate a rule.
    const bWallet = await walletService.createWallet('user-b', { name: 'Rent', category: 'RENT' });
    const bRule = await splitRuleService.createRule('user-b', {
      name: 'Rent Rule',
      destinationType: DESTINATION_TYPES.WALLET,
      destinationId: bWallet.id,
      allocationType: ALLOCATION_TYPES.FIXED,
      value: 1_000_000,
      priority: 1
    });
    await assert.rejects(() => splitRuleService.activateRule('user-b', bRule.rule.id), {
      statusCode: 403,
      code: 'KYC_NOT_APPROVED'
    });

    // Non-empty wallet cannot be deleted.
    walletBalance = 500_000;
    await assert.rejects(() => walletService.deleteWallet('user-a', wallet.id), {
      statusCode: 422,
      code: 'WALLET_NOT_EMPTY'
    });
  });
});
