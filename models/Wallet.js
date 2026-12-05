import mongoose from 'mongoose';
import { CURRENCY_NGN, WALLET_CATEGORIES } from '../config/constants.js';

const walletSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    category: { type: String, enum: WALLET_CATEGORIES, required: true },
    targetAmount: { type: Number, default: null },
    description: { type: String, trim: true, maxlength: 240, default: null },
    currency: { type: String, default: CURRENCY_NGN },
    deletedAt: { type: Date, default: null, index: true }
  },
  { timestamps: true }
);

walletSchema.index({ userId: 1, deletedAt: 1 });

export const Wallet = mongoose.models.Wallet || mongoose.model('Wallet', walletSchema);
