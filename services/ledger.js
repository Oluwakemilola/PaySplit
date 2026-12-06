import {
  CURRENCY_NGN,
  JOURNAL_TYPES,
  LEDGER_ACCOUNT_TYPES,
  LEDGER_DIRECTIONS,
  TRANSACTION_TYPES
} from '../config/constants.js';
import { Journal } from '../models/Journal.js';
import { LedgerAccount } from '../models/LedgerAccount.js';
import { LedgerEntry } from '../models/LedgerEntry.js';
import { ApiError } from '../utils/ApiError.js';
import { add, assertPositiveKobo } from '../utils/money.js';

function withSession(query, session) {
  return session ? query.session(session) : query;
}

async function runSessionAware(tasks, session) {
  if (!session) {
    return Promise.all(tasks.map((task) => task()));
  }
  // MongoDB transactions cannot multiplex concurrent commands on a single ClientSession.
  const results = [];
  for (const task of tasks) {
    results.push(await task());
  }
  return results;
}

/**
 * Responsibility: Post balanced, idempotent double-entry journals and derive authoritative account balances.
 * Inputs: Journal references, account descriptors, entry legs, and optional Mongoose ClientSession.
 * Outputs: Created or replayed Journal records and derived integer-kobo account balances.
 * Dependencies: models/LedgerAccount.js, models/Journal.js, models/LedgerEntry.js, config/constants.js, utils/money.js, utils/ApiError.js.
 */
export function createLedgerService({
  LedgerAccountModel = LedgerAccount,
  JournalModel = Journal,
  LedgerEntryModel = LedgerEntry
} = {}) {
  async function ensureAccount({ type, ownerId = null, walletId = null, currency = CURRENCY_NGN }, session = null) {
    try {
      return await LedgerAccountModel.findOneAndUpdate(
        { type, ownerId, walletId, currency },
        { $setOnInsert: { type, ownerId, walletId, currency } },
        { upsert: true, returnDocument: 'after', session }
      );
    } catch (err) {
      if (err?.code === 11000) {
        return withSession(
          LedgerAccountModel.findOne({ type, ownerId, walletId, currency }),
          session
        );
      }
      throw err;
    }
  }

  async function postJournal(
    {
      reference,
      type,
      transactionType,
      userId = null,
      salaryPaymentId = null,
      executionId = null,
      executionItemId = null,
      transferId = null,
      walletId = null,
      beneficiaryId = null,
      description = '',
      entries = [],
      meta = {},
      currency = CURRENCY_NGN
    },
    session = null
  ) {
    if (!reference || typeof reference !== 'string') {
      throw ApiError.badRequest('Journal reference is required', 'INVALID_JOURNAL_REFERENCE');
    }
    if (!Array.isArray(entries) || entries.length < 2) {
      throw ApiError.unprocessable('Journal must contain at least two entries', 'UNBALANCED_JOURNAL');
    }

    let totalDebits = 0;
    let totalCredits = 0;
    for (const entry of entries) {
      assertPositiveKobo(entry.amount, 'entry.amount');
      if (entry.direction === LEDGER_DIRECTIONS.DEBIT) {
        totalDebits = add(totalDebits, entry.amount);
      } else if (entry.direction === LEDGER_DIRECTIONS.CREDIT) {
        totalCredits = add(totalCredits, entry.amount);
      } else {
        throw ApiError.badRequest('Invalid ledger entry direction', 'INVALID_LEDGER_DIRECTION');
      }
    }

    if (totalDebits !== totalCredits) {
      throw ApiError.unprocessable(
        `Unbalanced journal rejected: debits (${totalDebits}) !== credits (${totalCredits})`,
        'UNBALANCED_JOURNAL'
      );
    }

    const existing = await withSession(JournalModel.findOne({ reference }), session);
    if (existing) {
      return { journal: existing, replayed: true };
    }

    let journal;
    try {
      const created = await JournalModel.create(
        [
          {
            reference,
            type,
            transactionType,
            status: 'POSTED',
            userId,
            salaryPaymentId,
            executionId,
            executionItemId,
            transferId,
            walletId,
            beneficiaryId,
            amount: totalDebits,
            currency,
            description,
            meta
          }
        ],
        session ? { session } : undefined
      );
      journal = created[0];
    } catch (err) {
      if (err?.code === 11000) {
        const winner = await withSession(JournalModel.findOne({ reference }), session);
        if (winner) {
          return { journal: winner, replayed: true };
        }
      }
      throw err;
    }

    const entryDocs = entries.map((entry) => ({
      journalId: journal._id,
      accountId: entry.accountId,
      direction: entry.direction,
      amount: entry.amount,
      currency
    }));

    await LedgerEntryModel.create(
      entryDocs,
      session ? { session, ordered: true } : { ordered: true }
    );

    return { journal, replayed: false };
  }

  async function summarizeAccount(accountId, session = null) {
    if (!accountId) {
      return { credits: 0, debits: 0, balance: 0 };
    }

    const pipeline = [
      { $match: { accountId } },
      {
        $group: {
          _id: '$direction',
          total: { $sum: '$amount' }
        }
      }
    ];
    const agg = LedgerEntryModel.aggregate(pipeline);
    if (session) {
      agg.session(session);
    }
    const rows = await agg;

    let credits = 0;
    let debits = 0;
    for (const row of rows) {
      if (row._id === LEDGER_DIRECTIONS.CREDIT) credits = row.total;
      if (row._id === LEDGER_DIRECTIONS.DEBIT) debits = row.total;
    }

    return { credits, debits, balance: credits - debits };
  }

  return {
    ensureAccount,
    postJournal,
    summarizeAccount,

    async postPayIn(
      { userId, salaryPaymentId, amount, reference = `payin:${salaryPaymentId}`, description = 'Salary payment received', meta = {} },
      session = null
    ) {
      const [clearingAcc, collectionAcc] = await runSessionAware(
        [
          () => ensureAccount({ type: LEDGER_ACCOUNT_TYPES.SYSTEM_PROVIDER_CLEARING }, session),
          () => ensureAccount({ type: LEDGER_ACCOUNT_TYPES.USER_COLLECTION, ownerId: userId }, session)
        ],
        session
      );

      return postJournal(
        {
          reference,
          type: JOURNAL_TYPES.PAY_IN,
          transactionType: TRANSACTION_TYPES.SALARY_RECEIVED,
          userId,
          salaryPaymentId,
          amount,
          description,
          meta,
          entries: [
            { accountId: clearingAcc._id, direction: LEDGER_DIRECTIONS.DEBIT, amount },
            { accountId: collectionAcc._id, direction: LEDGER_DIRECTIONS.CREDIT, amount }
          ]
        },
        session
      );
    },

    async postWalletAllocation(
      {
        userId,
        walletId,
        salaryPaymentId,
        executionId,
        executionItemId,
        amount,
        reference = `alloc:${executionItemId}`,
        description = 'Wallet allocation',
        meta = {}
      },
      session = null
    ) {
      const [collectionAcc, walletAcc] = await runSessionAware(
        [
          () => ensureAccount({ type: LEDGER_ACCOUNT_TYPES.USER_COLLECTION, ownerId: userId }, session),
          () => ensureAccount({ type: LEDGER_ACCOUNT_TYPES.USER_WALLET, ownerId: userId, walletId }, session)
        ],
        session
      );

      return postJournal(
        {
          reference,
          type: JOURNAL_TYPES.WALLET_ALLOCATION,
          transactionType: TRANSACTION_TYPES.WALLET_ALLOCATION,
          userId,
          salaryPaymentId,
          executionId,
          executionItemId,
          walletId,
          amount,
          description,
          meta,
          entries: [
            { accountId: collectionAcc._id, direction: LEDGER_DIRECTIONS.DEBIT, amount },
            { accountId: walletAcc._id, direction: LEDGER_DIRECTIONS.CREDIT, amount }
          ]
        },
        session
      );
    },

    async postPayoutHold(
      {
        userId,
        beneficiaryId,
        salaryPaymentId,
        executionId,
        executionItemId,
        transferId,
        amount,
        reference = `hold:${executionItemId}`,
        description = 'Beneficiary payout hold',
        meta = {}
      },
      session = null
    ) {
      const [collectionAcc, inFlightAcc] = await runSessionAware(
        [
          () => ensureAccount({ type: LEDGER_ACCOUNT_TYPES.USER_COLLECTION, ownerId: userId }, session),
          () => ensureAccount({ type: LEDGER_ACCOUNT_TYPES.USER_IN_FLIGHT, ownerId: userId }, session)
        ],
        session
      );

      return postJournal(
        {
          reference,
          type: JOURNAL_TYPES.PAYOUT_HOLD,
          transactionType: TRANSACTION_TYPES.BENEFICIARY_TRANSFER,
          userId,
          beneficiaryId,
          salaryPaymentId,
          executionId,
          executionItemId,
          transferId,
          amount,
          description,
          meta,
          entries: [
            { accountId: collectionAcc._id, direction: LEDGER_DIRECTIONS.DEBIT, amount },
            { accountId: inFlightAcc._id, direction: LEDGER_DIRECTIONS.CREDIT, amount }
          ]
        },
        session
      );
    },

    async postPayoutSettle(
      {
        userId,
        beneficiaryId,
        salaryPaymentId,
        executionId,
        executionItemId,
        transferId,
        amount,
        reference = `settle:${transferId}`,
        description = 'Beneficiary payout settled',
        meta = {}
      },
      session = null
    ) {
      const [inFlightAcc, payoutClearingAcc] = await runSessionAware(
        [
          () => ensureAccount({ type: LEDGER_ACCOUNT_TYPES.USER_IN_FLIGHT, ownerId: userId }, session),
          () => ensureAccount({ type: LEDGER_ACCOUNT_TYPES.SYSTEM_PAYOUT_CLEARING }, session)
        ],
        session
      );

      return postJournal(
        {
          reference,
          type: JOURNAL_TYPES.PAYOUT_SETTLE,
          transactionType: TRANSACTION_TYPES.BENEFICIARY_TRANSFER,
          userId,
          beneficiaryId,
          salaryPaymentId,
          executionId,
          executionItemId,
          transferId,
          amount,
          description,
          meta,
          entries: [
            { accountId: inFlightAcc._id, direction: LEDGER_DIRECTIONS.DEBIT, amount },
            { accountId: payoutClearingAcc._id, direction: LEDGER_DIRECTIONS.CREDIT, amount }
          ]
        },
        session
      );
    },

    async postPayoutReversal(
      {
        userId,
        beneficiaryId,
        salaryPaymentId,
        executionId,
        executionItemId,
        transferId,
        amount,
        reference = `reverse:${transferId}`,
        description = 'Beneficiary payout reversed',
        meta = {}
      },
      session = null
    ) {
      const [inFlightAcc, collectionAcc] = await runSessionAware(
        [
          () => ensureAccount({ type: LEDGER_ACCOUNT_TYPES.USER_IN_FLIGHT, ownerId: userId }, session),
          () => ensureAccount({ type: LEDGER_ACCOUNT_TYPES.USER_COLLECTION, ownerId: userId }, session)
        ],
        session
      );

      return postJournal(
        {
          reference,
          type: JOURNAL_TYPES.PAYOUT_REVERSAL,
          transactionType: TRANSACTION_TYPES.REVERSAL,
          userId,
          beneficiaryId,
          salaryPaymentId,
          executionId,
          executionItemId,
          transferId,
          amount,
          description,
          meta,
          entries: [
            { accountId: inFlightAcc._id, direction: LEDGER_DIRECTIONS.DEBIT, amount },
            { accountId: collectionAcc._id, direction: LEDGER_DIRECTIONS.CREDIT, amount }
          ]
        },
        session
      );
    },

    async postWalletToSalary(
      { userId, walletId, amount, reference, description = 'Move from wallet to salary account', meta = {} },
      session = null
    ) {
      const [walletAcc, collectionAcc] = await runSessionAware(
        [
          () => ensureAccount({ type: LEDGER_ACCOUNT_TYPES.USER_WALLET, ownerId: userId, walletId }, session),
          () => ensureAccount({ type: LEDGER_ACCOUNT_TYPES.USER_COLLECTION, ownerId: userId }, session)
        ],
        session
      );

      return postJournal(
        {
          reference,
          type: JOURNAL_TYPES.WALLET_TO_SALARY,
          transactionType: TRANSACTION_TYPES.WALLET_TO_SALARY,
          userId,
          walletId,
          amount,
          description,
          meta,
          entries: [
            { accountId: walletAcc._id, direction: LEDGER_DIRECTIONS.DEBIT, amount },
            { accountId: collectionAcc._id, direction: LEDGER_DIRECTIONS.CREDIT, amount }
          ]
        },
        session
      );
    },

    async getWalletSummary(userId, walletId, session = null) {
      const walletAcc = await withSession(
        LedgerAccountModel.findOne({
          type: LEDGER_ACCOUNT_TYPES.USER_WALLET,
          ownerId: userId,
          walletId
        }).lean(),
        session
      );
      if (!walletAcc) {
        return {
          availableBalance: 0,
          totalAllocated: 0,
          totalMovedToSalary: 0,
          pendingAmount: 0
        };
      }

      const { credits, debits, balance } = await summarizeAccount(walletAcc._id, session);
      return {
        availableBalance: balance,
        totalAllocated: credits,
        totalMovedToSalary: debits,
        pendingAmount: 0
      };
    },

    async getUserAccountBalances(userId, session = null) {
      const [collectionAcc, inFlightAcc, walletAccs] = await runSessionAware(
        [
          () =>
            withSession(
              LedgerAccountModel.findOne({
                type: LEDGER_ACCOUNT_TYPES.USER_COLLECTION,
                ownerId: userId
              }).lean(),
              session
            ),
          () =>
            withSession(
              LedgerAccountModel.findOne({
                type: LEDGER_ACCOUNT_TYPES.USER_IN_FLIGHT,
                ownerId: userId
              }).lean(),
              session
            ),
          () =>
            withSession(
              LedgerAccountModel.find({
                type: LEDGER_ACCOUNT_TYPES.USER_WALLET,
                ownerId: userId
              }).lean(),
              session
            )
        ],
        session
      );

      const [collectionSummary, inFlightSummary, ...walletSummaries] = await runSessionAware(
        [
          () => summarizeAccount(collectionAcc?._id, session),
          () => summarizeAccount(inFlightAcc?._id, session),
          ...walletAccs.map((w) => () => summarizeAccount(w._id, session))
        ],
        session
      );

      const totalWalletBalance = walletSummaries.reduce((sum, s) => sum + s.balance, 0);

      return {
        collectionBalance: collectionSummary.balance,
        inFlightBalance: inFlightSummary.balance,
        totalWalletBalance
      };
    },

    async getGlobalTrialBalance(session = null) {
      const agg = LedgerEntryModel.aggregate([
        {
          $group: {
            _id: '$direction',
            total: { $sum: '$amount' }
          }
        }
      ]);
      if (session) {
        agg.session(session);
      }
      const rows = await agg;
      let totalDebits = 0;
      let totalCredits = 0;
      for (const row of rows) {
        if (row._id === LEDGER_DIRECTIONS.DEBIT) totalDebits = row.total;
        if (row._id === LEDGER_DIRECTIONS.CREDIT) totalCredits = row.total;
      }
      return {
        totalDebits,
        totalCredits,
        balanced: totalDebits === totalCredits
      };
    }
  };
}
