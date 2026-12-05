import mongoose from 'mongoose';
import { CURRENCY_NGN, LEDGER_DIRECTIONS } from '../config/constants.js';

const ledgerEntrySchema = new mongoose.Schema(
  {
    journalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Journal',
      required: true,
      index: true
    },
    accountId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'LedgerAccount',
      required: true,
      index: true
    },
    direction: { type: String, enum: Object.values(LEDGER_DIRECTIONS), required: true },
    amount: { type: Number, required: true },
    currency: { type: String, default: CURRENCY_NGN, required: true },
    createdAt: { type: Date, default: Date.now, index: true }
  },
  { versionKey: false }
);

ledgerEntrySchema.index({ accountId: 1, direction: 1 });

function rejectMutation() {
  throw new Error('Ledger entries are immutable and cannot be updated or deleted');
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
  ledgerEntrySchema.pre(hook, rejectMutation);
}

export const LedgerEntry =
  mongoose.models.LedgerEntry || mongoose.model('LedgerEntry', ledgerEntrySchema);
