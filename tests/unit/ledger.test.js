import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import { LEDGER_DIRECTIONS } from '../../config/constants.js';
import { Journal } from '../../models/Journal.js';
import { LedgerEntry } from '../../models/LedgerEntry.js';
import { createLedgerService } from '../../services/ledger.js';

function makeLedgerStore() {
  const accounts = [];
  const journals = [];
  const entries = [];

  const LedgerAccountModel = {
    async findOneAndUpdate(filter, update) {
      let acc = accounts.find(
        (a) =>
          a.type === filter.type &&
          String(a.ownerId) === String(filter.ownerId) &&
          String(a.walletId) === String(filter.walletId) &&
          a.currency === filter.currency
      );
      if (!acc) {
        acc = { _id: crypto.randomUUID(), ...update.$setOnInsert };
        accounts.push(acc);
      }
      return acc;
    },
    findOne(filter) {
      const acc = accounts.find(
        (a) =>
          a.type === filter.type &&
          String(a.ownerId) === String(filter.ownerId) &&
          (filter.walletId === undefined || String(a.walletId) === String(filter.walletId))
      );
      return {
        lean: async () => (acc ? { ...acc } : null),
        session() {
          return this;
        }
      };
    },
    find(filter) {
      const list = accounts.filter(
        (a) => a.type === filter.type && String(a.ownerId) === String(filter.ownerId)
      );
      return {
        lean: async () => list.map((a) => ({ ...a })),
        session() {
          return this;
        }
      };
    }
  };

  const JournalModel = {
    findOne(filter) {
      const found = journals.find((j) => j.reference === filter.reference) || null;
      return {
        session() {
          return this;
        },
        then: (resolve, reject) => Promise.resolve(found).then(resolve, reject)
      };
    },
    async create(docs) {
      const arr = Array.isArray(docs) ? docs : [docs];
      const created = [];
      for (const doc of arr) {
        if (journals.some((j) => j.reference === doc.reference)) {
          const err = new Error('duplicate journal reference');
          err.code = 11000;
          throw err;
        }
        const saved = { _id: crypto.randomUUID(), ...doc };
        journals.push(saved);
        created.push(saved);
      }
      return created;
    }
  };

  const LedgerEntryModel = {
    async create(docs) {
      const arr = Array.isArray(docs) ? docs : [docs];
      const created = arr.map((d) => {
        const saved = { _id: crypto.randomUUID(), ...d };
        entries.push(saved);
        return saved;
      });
      return created;
    },
    aggregate(pipeline) {
      const match = pipeline.find((s) => s.$match)?.$match;
      const filtered = match ? entries.filter((e) => e.accountId === match.accountId) : entries;
      const totals = new Map();
      for (const e of filtered) {
        totals.set(e.direction, (totals.get(e.direction) || 0) + e.amount);
      }
      const rows = [...totals.entries()].map(([_id, total]) => ({ _id, total }));
      return {
        session() {
          return this;
        },
        then: (resolve, reject) => Promise.resolve(rows).then(resolve, reject)
      };
    }
  };

  return { accounts, journals, entries, LedgerAccountModel, JournalModel, LedgerEntryModel };
}

describe('Phase 5: Double-entry ledger service', () => {
  it('rejects unbalanced journals and invalid entries before persisting', async () => {
    const store = makeLedgerStore();
    const ledger = createLedgerService(store);

    await assert.rejects(
      () =>
        ledger.postJournal({
          reference: 'bad-1',
          type: 'PAY_IN',
          transactionType: 'SALARY_RECEIVED',
          entries: [
            { accountId: 'a1', direction: LEDGER_DIRECTIONS.DEBIT, amount: 1000 },
            { accountId: 'a2', direction: LEDGER_DIRECTIONS.CREDIT, amount: 900 }
          ]
        }),
      { statusCode: 422, code: 'UNBALANCED_JOURNAL' }
    );
    assert.equal(store.journals.length, 0);
    assert.equal(store.entries.length, 0);

    await assert.rejects(
      () =>
        ledger.postJournal({
          reference: 'bad-2',
          type: 'PAY_IN',
          transactionType: 'SALARY_RECEIVED',
          entries: [{ accountId: 'a1', direction: LEDGER_DIRECTIONS.DEBIT, amount: 1000 }]
        }),
      { statusCode: 422, code: 'UNBALANCED_JOURNAL' }
    );
  });

  it('replays a journal reference as a no-op and derives accurate balances', async () => {
    const store = makeLedgerStore();
    const ledger = createLedgerService(store);

    const userId = 'user-1';
    const walletId = 'wallet-1';

    const p1 = await ledger.postPayIn({ userId, salaryPaymentId: 'pay-1', amount: 60_000_000 });
    const p1Replay = await ledger.postPayIn({ userId, salaryPaymentId: 'pay-1', amount: 60_000_000 });
    assert.equal(p1.replayed, false);
    assert.equal(p1Replay.replayed, true);
    assert.equal(store.journals.length, 1);

    await ledger.postWalletAllocation({
      userId,
      walletId,
      salaryPaymentId: 'pay-1',
      executionId: 'exec-1',
      executionItemId: 'item-1',
      amount: 20_000_000
    });
    await ledger.postPayoutHold({
      userId,
      beneficiaryId: 'ben-1',
      salaryPaymentId: 'pay-1',
      executionId: 'exec-1',
      executionItemId: 'item-2',
      transferId: 'tr-1',
      amount: 10_000_000
    });
    await ledger.postPayoutHold({
      userId,
      beneficiaryId: 'ben-2',
      salaryPaymentId: 'pay-1',
      executionId: 'exec-1',
      executionItemId: 'item-3',
      transferId: 'tr-2',
      amount: 5_000_000
    });
    await ledger.postPayoutSettle({
      userId,
      beneficiaryId: 'ben-1',
      salaryPaymentId: 'pay-1',
      executionId: 'exec-1',
      executionItemId: 'item-2',
      transferId: 'tr-1',
      amount: 10_000_000
    });
    await ledger.postPayoutReversal({
      userId,
      beneficiaryId: 'ben-2',
      salaryPaymentId: 'pay-1',
      executionId: 'exec-1',
      executionItemId: 'item-3',
      transferId: 'tr-2',
      amount: 5_000_000
    });
    await ledger.postWalletToSalary({
      userId,
      walletId,
      amount: 2_000_000,
      reference: 'w2s:1'
    });

    const walletSummary = await ledger.getWalletSummary(userId, walletId);
    assert.deepEqual(walletSummary, {
      availableBalance: 18_000_000,
      totalAllocated: 20_000_000,
      totalMovedToSalary: 2_000_000,
      pendingAmount: 0
    });

    const userBalances = await ledger.getUserAccountBalances(userId);
    assert.deepEqual(userBalances, {
      collectionBalance: 32_000_000,
      inFlightBalance: 0,
      totalWalletBalance: 18_000_000
    });

    const trial = await ledger.getGlobalTrialBalance();
    assert.equal(trial.balanced, true);
    assert.equal(trial.totalDebits, trial.totalCredits);
  });

  it('enforces immutability hooks on Journal and LedgerEntry Mongoose models', async () => {
    await assert.rejects(() => Journal.updateOne({}, { $set: { amount: 1 } }), /immutable/);
    await assert.rejects(() => Journal.deleteMany({}), /immutable/);
    await assert.rejects(() => LedgerEntry.updateOne({}, { $set: { amount: 1 } }), /immutable/);
    await assert.rejects(() => LedgerEntry.deleteOne({}), /immutable/);
  });

  it('never executes concurrent MongoDB commands on the same ClientSession (prevents code 117)', async () => {
    const base = makeLedgerStore();
    let inFlight = 0;

    async function guardSession(session, fn) {
      if (!session) return fn();
      inFlight += 1;
      if (inFlight > 1) {
        inFlight -= 1;
        const err = new Error('ConflictingOperationInProgress');
        err.code = 117;
        throw err;
      }
      try {
        await new Promise((r) => setTimeout(r, 2));
        return await fn();
      } finally {
        inFlight -= 1;
      }
    }

    const strictModels = {
      LedgerAccountModel: {
        findOneAndUpdate(filter, update, options = {}) {
          return guardSession(options.session, () =>
            base.LedgerAccountModel.findOneAndUpdate(filter, update, options)
          );
        },
        findOne(filter) {
          let activeSession = null;
          const query = {
            lean() {
              return query;
            },
            session(s) {
              activeSession = s;
              return query;
            },
            then: (resolve, reject) =>
              guardSession(activeSession, () => base.LedgerAccountModel.findOne(filter).lean()).then(
                resolve,
                reject
              )
          };
          return query;
        },
        find(filter) {
          let activeSession = null;
          const query = {
            lean() {
              return query;
            },
            session(s) {
              activeSession = s;
              return query;
            },
            then: (resolve, reject) =>
              guardSession(activeSession, () => base.LedgerAccountModel.find(filter).lean()).then(
                resolve,
                reject
              )
          };
          return query;
        }
      },
      JournalModel: {
        findOne(filter) {
          let activeSession = null;
          return {
            session(s) {
              activeSession = s;
              return this;
            },
            then: (resolve, reject) =>
              guardSession(activeSession, () => base.JournalModel.findOne(filter)).then(resolve, reject)
          };
        },
        create(docs, options = {}) {
          return guardSession(options.session, () => base.JournalModel.create(docs, options));
        }
      },
      LedgerEntryModel: {
        create(docs, options = {}) {
          return guardSession(options.session, () => base.LedgerEntryModel.create(docs, options));
        },
        aggregate(pipeline) {
          let activeSession = null;
          return {
            session(s) {
              activeSession = s;
              return this;
            },
            then: (resolve, reject) =>
              guardSession(activeSession, () => base.LedgerEntryModel.aggregate(pipeline)).then(
                resolve,
                reject
              )
          };
        }
      }
    };

    const ledger = createLedgerService(strictModels);
    const mockSession = { id: 'tx-session-1' };

    await ledger.postPayIn({ userId: 'u1', salaryPaymentId: 'p1', amount: 100_000 }, mockSession);
    await ledger.postWalletAllocation(
      { userId: 'u1', walletId: 'w1', salaryPaymentId: 'p1', executionId: 'e1', executionItemId: 'i1', amount: 30_000 },
      mockSession
    );
    await ledger.postPayoutHold(
      { userId: 'u1', beneficiaryId: 'b1', salaryPaymentId: 'p1', executionId: 'e1', executionItemId: 'i2', transferId: 't1', amount: 20_000 },
      mockSession
    );
    await ledger.postPayoutSettle(
      { userId: 'u1', beneficiaryId: 'b1', salaryPaymentId: 'p1', executionId: 'e1', executionItemId: 'i2', transferId: 't1', amount: 20_000 },
      mockSession
    );
    await ledger.postPayoutReversal(
      { userId: 'u1', beneficiaryId: 'b1', salaryPaymentId: 'p1', executionId: 'e1', executionItemId: 'i3', transferId: 't2', amount: 5_000 },
      mockSession
    );
    await ledger.postWalletToSalary(
      { userId: 'u1', walletId: 'w1', amount: 10_000, reference: 'w2s:strict' },
      mockSession
    );

    const balances = await ledger.getUserAccountBalances('u1', mockSession);
    assert.equal(balances.totalWalletBalance, 20_000);
    const summary = await ledger.getWalletSummary('u1', 'w1', mockSession);
    assert.equal(summary.availableBalance, 20_000);
    const trial = await ledger.getGlobalTrialBalance(mockSession);
    assert.equal(trial.balanced, true);
  });
});
