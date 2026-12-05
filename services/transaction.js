import {
  JOURNAL_TYPES,
  LEDGER_DIRECTIONS,
  TRANSACTION_TYPES,
  TRANSFER_STATUSES
} from '../config/constants.js';
import { Beneficiary } from '../models/Beneficiary.js';
import { Journal } from '../models/Journal.js';
import { SalaryAccount } from '../models/SalaryAccount.js';
import { SalaryPayment } from '../models/SalaryPayment.js';
import { Transfer } from '../models/Transfer.js';
import { User } from '../models/User.js';
import { Wallet } from '../models/Wallet.js';
import { ApiError } from '../utils/ApiError.js';
import { formatNGN } from '../utils/money.js';

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function escapeCsvCell(value) {
  const raw = String(value ?? '');
  // Neutralize spreadsheet formula prefixes (=, +, -, @) before RFC-4180 quoting.
  const safe = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function deriveUserFacingStatus(journal, transfer) {
  if (journal.type !== JOURNAL_TYPES.PAYOUT_HOLD) {
    return 'SUCCESS';
  }
  if (!transfer) {
    return 'PENDING';
  }
  if (transfer.status === TRANSFER_STATUSES.SUCCESS) {
    return 'SUCCESS';
  }
  if (transfer.status === TRANSFER_STATUSES.FAILED) {
    return 'FAILED';
  }
  if (transfer.status === TRANSFER_STATUSES.REVERSED) {
    return 'REVERSED';
  }
  if (transfer.status === TRANSFER_STATUSES.UNCERTAIN) {
    return 'UNCERTAIN';
  }
  return 'PENDING';
}

/**
 * Responsibility: Project immutable double-entry journals into client-facing transactions, receipts, and CSV statements.
 * Inputs: Authenticated userId, query filters, pagination, and date ranges.
 * Outputs: Filtered transaction views, JSON receipts for completed movements, and reconciled CSV statements.
 * Dependencies: models/Journal.js, models/Transfer.js, models/Wallet.js, models/Beneficiary.js, models/SalaryAccount.js.
 */
export function createTransactionService({
  JournalModel = Journal,
  TransferModel = Transfer,
  WalletModel = Wallet,
  BeneficiaryModel = Beneficiary,
  SalaryAccountModel = SalaryAccount,
  SalaryPaymentModel = SalaryPayment,
  UserModel = User
} = {}) {
  async function enrichJournals(journals, userId) {
    if (journals.length === 0) {
      return [];
    }

    const walletIds = [...new Set(journals.filter((j) => j.walletId).map((j) => j.walletId))];
    const benIds = [...new Set(journals.filter((j) => j.beneficiaryId).map((j) => j.beneficiaryId))];
    const transferIds = [...new Set(journals.filter((j) => j.transferId).map((j) => j.transferId))];
    const paymentIds = [
      ...new Set(journals.filter((j) => j.salaryPaymentId).map((j) => j.salaryPaymentId))
    ];

    const [wallets, beneficiaries, transfers, payments, salaryAccount] = await Promise.all([
      walletIds.length ? WalletModel.find({ _id: { $in: walletIds }, userId }).select('name category').lean() : [],
      benIds.length
        ? BeneficiaryModel.find({ _id: { $in: benIds }, userId })
            .select('name category bankName accountNumberMasked')
            .lean()
        : [],
      transferIds.length ? TransferModel.find({ _id: { $in: transferIds }, userId }).lean() : [],
      paymentIds.length
        ? SalaryPaymentModel.find({ _id: { $in: paymentIds }, userId })
            .select('providerReference source')
            .lean()
        : [],
      SalaryAccountModel.findOne({ userId }).select('accountNumber bankName accountName').lean()
    ]);

    const walletMap = new Map(wallets.map((w) => [String(w._id), w]));
    const benMap = new Map(beneficiaries.map((b) => [String(b._id), b]));
    const transferMap = new Map(transfers.map((t) => [String(t._id), t]));
    const paymentMap = new Map(payments.map((p) => [String(p._id), p]));

    return journals.map((journal) => {
      const wallet = journal.walletId ? walletMap.get(String(journal.walletId)) : null;
      const beneficiary = journal.beneficiaryId ? benMap.get(String(journal.beneficiaryId)) : null;
      const transfer = journal.transferId ? transferMap.get(String(journal.transferId)) : null;
      const payment = journal.salaryPaymentId ? paymentMap.get(String(journal.salaryPaymentId)) : null;

      const status = deriveUserFacingStatus(journal, transfer);
      const collectionLabel = salaryAccount
        ? `Salary Account (${salaryAccount.bankName || 'Collection'})`
        : 'Salary Collection Account';

      let source = collectionLabel;
      let destination = collectionLabel;
      let category = null;

      if (journal.transactionType === TRANSACTION_TYPES.SALARY_RECEIVED) {
        source = 'External Employer / Pay-in';
        destination = collectionLabel;
      } else if (journal.transactionType === TRANSACTION_TYPES.WALLET_ALLOCATION) {
        source = collectionLabel;
        destination = wallet ? `${wallet.name} Wallet` : 'Wallet';
        category = wallet?.category || null;
      } else if (journal.transactionType === TRANSACTION_TYPES.BENEFICIARY_TRANSFER) {
        source = collectionLabel;
        destination = beneficiary
          ? `${beneficiary.name} (${beneficiary.bankName} ${beneficiary.accountNumberMasked})`
          : 'Beneficiary';
        category = beneficiary?.category || null;
      } else if (journal.transactionType === TRANSACTION_TYPES.WALLET_TO_SALARY) {
        source = wallet ? `${wallet.name} Wallet` : 'Wallet';
        destination = collectionLabel;
        category = wallet?.category || null;
      } else if (journal.transactionType === TRANSACTION_TYPES.REVERSAL) {
        source = beneficiary ? `${beneficiary.name} (Reversal)` : 'Payout Reversal';
        destination = collectionLabel;
      }

      return {
        id: String(journal._id),
        reference: journal.reference,
        type: journal.transactionType,
        journalType: journal.type,
        status,
        statusNote:
          status === 'UNCERTAIN'
            ? 'Awaiting provider confirmation; reconciliation in progress'
            : transfer?.failureReason || null,
        amount: journal.amount,
        currency: journal.currency,
        description: journal.description,
        category,
        source,
        destination,
        walletId: journal.walletId ? String(journal.walletId) : null,
        beneficiaryId: journal.beneficiaryId ? String(journal.beneficiaryId) : null,
        salaryPaymentId: journal.salaryPaymentId ? String(journal.salaryPaymentId) : null,
        executionId: journal.executionId ? String(journal.executionId) : null,
        providerReference:
          transfer?.reference || payment?.providerReference || null,
        fee: 0,
        createdAt: journal.createdAt
      };
    });
  }

  return {
    async listTransactions(userId, filters, { page, limit, skip }) {
      // Exclude internal PAYOUT_SETTLE rows because PAYOUT_HOLD already tracks each beneficiary payout.
      const baseMatch = {
        userId,
        type: { $ne: JOURNAL_TYPES.PAYOUT_SETTLE }
      };

      if (filters.type) baseMatch.transactionType = filters.type;
      if (filters.walletId) baseMatch.walletId = filters.walletId;
      if (filters.beneficiaryId) baseMatch.beneficiaryId = filters.beneficiaryId;

      if (filters.from || filters.to) {
        baseMatch.createdAt = {};
        if (filters.from) baseMatch.createdAt.$gte = new Date(filters.from);
        if (filters.to) baseMatch.createdAt.$lte = new Date(filters.to);
      }

      if (filters.q) {
        const regex = new RegExp(escapeRegex(filters.q), 'i');
        baseMatch.$or = [{ reference: regex }, { description: regex }];
      }

      // Status filter depends on linked Transfer status for PAYOUT_HOLD journals, so evaluate projected list when status is supplied.
      if (filters.status) {
        const allMatching = await JournalModel.find(baseMatch).sort({ createdAt: -1 }).lean();
        const projected = await enrichJournals(allMatching, userId);
        const statusFiltered = projected.filter((tx) => tx.status === filters.status);
        return {
          items: statusFiltered.slice(skip, skip + limit),
          total: statusFiltered.length,
          page,
          limit
        };
      }

      const [journals, total] = await Promise.all([
        JournalModel.find(baseMatch).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
        JournalModel.countDocuments(baseMatch)
      ]);

      const items = await enrichJournals(journals, userId);
      return { items, total, page, limit };
    },

    async getTransaction(userId, transactionId) {
      const journal = await JournalModel.findOne({ _id: transactionId, userId }).lean();
      if (!journal) {
        throw ApiError.notFound('Transaction not found', 'TRANSACTION_NOT_FOUND');
      }
      const [enriched] = await enrichJournals([journal], userId);
      return enriched;
    },

    async getReceipt(userId, transactionId) {
      const journal = await JournalModel.findOne({ _id: transactionId, userId }).lean();
      if (!journal) {
        throw ApiError.notFound('Transaction not found', 'TRANSACTION_NOT_FOUND');
      }

      const [tx] = await enrichJournals([journal], userId);
      if (tx.status !== 'SUCCESS') {
        throw ApiError.unprocessable(
          `Receipt is only available for completed transactions (current status: ${tx.status})`,
          'RECEIPT_NOT_AVAILABLE'
        );
      }

      const user = await UserModel.findById(userId).select('firstName lastName email').lean();
      return {
        receiptNumber: `RCPT-${String(journal._id).slice(-8).toUpperCase()}`,
        transactionId: tx.id,
        reference: tx.reference,
        providerReference: tx.providerReference,
        type: tx.type,
        status: tx.status,
        amount: tx.amount,
        formattedAmount: formatNGN(tx.amount),
        currency: tx.currency,
        fee: 0,
        source: tx.source,
        destination: tx.destination,
        description: tx.description,
        accountHolder: user
          ? { name: `${user.firstName} ${user.lastName}`, email: user.email }
          : null,
        issuedAt: journal.createdAt
      };
    },

    async generateStatement(userId, { from, to }) {
      const fromDate = new Date(from);
      const toDate = new Date(to);
      if (fromDate > toDate) {
        throw ApiError.badRequest('"from" date must not be after "to" date', 'INVALID_DATE_RANGE');
      }

      const journals = await JournalModel.find({
        userId,
        createdAt: { $gte: fromDate, $lte: toDate }
      })
        .sort({ createdAt: 1 })
        .lean();

      const statementJournals = journals.filter((j) => j.type !== JOURNAL_TYPES.PAYOUT_SETTLE);
      const projected = await enrichJournals(statementJournals, userId);

      // Reconcile statement totals directly from underlying posted journals for the period.
      const totals = {
        salaryReceivedKobo: 0,
        walletAllocationsKobo: 0,
        beneficiaryHoldsKobo: 0,
        beneficiarySettledKobo: 0,
        reversalsKobo: 0,
        walletToSalaryKobo: 0
      };

      for (const journal of journals) {
        if (journal.type === JOURNAL_TYPES.PAY_IN) totals.salaryReceivedKobo += journal.amount;
        if (journal.type === JOURNAL_TYPES.WALLET_ALLOCATION) totals.walletAllocationsKobo += journal.amount;
        if (journal.type === JOURNAL_TYPES.PAYOUT_HOLD) totals.beneficiaryHoldsKobo += journal.amount;
        if (journal.type === JOURNAL_TYPES.PAYOUT_SETTLE) totals.beneficiarySettledKobo += journal.amount;
        if (journal.type === JOURNAL_TYPES.PAYOUT_REVERSAL) totals.reversalsKobo += journal.amount;
        if (journal.type === JOURNAL_TYPES.WALLET_TO_SALARY) totals.walletToSalaryKobo += journal.amount;
      }

      const netCollectionDeltaKobo =
        totals.salaryReceivedKobo -
        totals.walletAllocationsKobo -
        totals.beneficiaryHoldsKobo +
        totals.reversalsKobo +
        totals.walletToSalaryKobo;

      const lines = [
        ['Date', 'Reference', 'Type', 'Status', 'Direction', 'AmountKobo', 'FormattedAmount', 'Currency', 'Source', 'Destination', 'Description'].join(',')
      ];

      for (const tx of projected) {
        const direction =
          tx.type === TRANSACTION_TYPES.SALARY_RECEIVED || tx.type === TRANSACTION_TYPES.REVERSAL
            ? LEDGER_DIRECTIONS.CREDIT
            : LEDGER_DIRECTIONS.DEBIT;
        lines.push(
          [
            tx.createdAt.toISOString(),
            tx.reference,
            tx.type,
            tx.status,
            direction,
            tx.amount,
            formatNGN(tx.amount),
            tx.currency,
            tx.source,
            tx.destination,
            tx.description
          ]
            .map(escapeCsvCell)
            .join(',')
        );
      }

      lines.push('');
      lines.push(['SUMMARY_METRIC', 'AmountKobo', 'FormattedAmount'].join(','));
      lines.push(['SALARY_RECEIVED', totals.salaryReceivedKobo, formatNGN(totals.salaryReceivedKobo)].map(escapeCsvCell).join(','));
      lines.push(['WALLET_ALLOCATIONS', totals.walletAllocationsKobo, formatNGN(totals.walletAllocationsKobo)].map(escapeCsvCell).join(','));
      lines.push(['BENEFICIARY_TRANSFERS_INITIATED', totals.beneficiaryHoldsKobo, formatNGN(totals.beneficiaryHoldsKobo)].map(escapeCsvCell).join(','));
      lines.push(['BENEFICIARY_TRANSFERS_SETTLED', totals.beneficiarySettledKobo, formatNGN(totals.beneficiarySettledKobo)].map(escapeCsvCell).join(','));
      lines.push(['REVERSALS', totals.reversalsKobo, formatNGN(totals.reversalsKobo)].map(escapeCsvCell).join(','));
      lines.push(['WALLET_TO_SALARY', totals.walletToSalaryKobo, formatNGN(totals.walletToSalaryKobo)].map(escapeCsvCell).join(','));
      lines.push(['NET_COLLECTION_CHANGE', netCollectionDeltaKobo, formatNGN(netCollectionDeltaKobo)].map(escapeCsvCell).join(','));

      return {
        csv: lines.join('\n'),
        filename: `paysplit-statement-${fromDate.toISOString().slice(0, 10)}-to-${toDate.toISOString().slice(0, 10)}.csv`,
        totals: { ...totals, netCollectionDeltaKobo },
        transactionCount: projected.length
      };
    }
  };
}
