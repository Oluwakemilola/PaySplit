import mongoose from 'mongoose';
import { CURRENCY_NGN, LEDGER_ACCOUNT_TYPES } from '../config/constants.js';

const ledgerAccountSchema = new mongoose.Schema(
  {
    ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    type: { type: String, enum: Object.values(LEDGER_ACCOUNT_TYPES), required: true },
    walletId: { type: mongoose.Schema.Types.ObjectId, ref: 'Wallet', default: null },
    currency: { type: String, default: CURRENCY_NGN, required: true }
  },
  { timestamps: true }
);

// Ensures one logical ledger account per system clearing pool, user collection/in-flight pool, or wallet.
ledgerAccountSchema.index(
  { type: 1, ownerId: 1, walletId: 1, currency: 1 },
  { unique: true }
);

export const LedgerAccount =
  mongoose.models.LedgerAccount || mongoose.model('LedgerAccount', ledgerAccountSchema);
