import mongoose from 'mongoose';
import { CURRENCY_NGN, JOURNAL_TYPES, TRANSACTION_TYPES } from '../config/constants.js';

const journalSchema = new mongoose.Schema(
  {
    reference: { type: String, required: true, unique: true },
    type: { type: String, enum: Object.values(JOURNAL_TYPES), required: true, index: true },
    transactionType: {
      type: String,
      enum: Object.values(TRANSACTION_TYPES),
      required: true,
      index: true
    },
    status: { type: String, enum: ['POSTED'], default: 'POSTED' },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    salaryPaymentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SalaryPayment',
      default: null,
      index: true
    },
    executionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SplitExecution',
      default: null,
      index: true
    },
    executionItemId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ExecutionItem',
      default: null
    },
    transferId: { type: mongoose.Schema.Types.ObjectId, ref: 'Transfer', default: null },
    walletId: { type: mongoose.Schema.Types.ObjectId, ref: 'Wallet', default: null, index: true },
    beneficiaryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Beneficiary',
      default: null,
      index: true
    },
    amount: { type: Number, required: true },
    currency: { type: String, default: CURRENCY_NGN, required: true },
    description: { type: String, default: '' },
    meta: { type: mongoose.Schema.Types.Mixed, default: {} }
  },
  { timestamps: true }
);

function rejectMutation() {
  throw new Error('Ledger journals are immutable; post a reversing journal instead');
}

for (const hook of [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete'
]) {
  journalSchema.pre(hook, rejectMutation);
}

export const Journal = mongoose.models.Journal || mongoose.model('Journal', journalSchema);
