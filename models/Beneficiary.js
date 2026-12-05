import mongoose from 'mongoose';
import { BENEFICIARY_CATEGORIES, CURRENCY_NGN } from '../config/constants.js';

const beneficiarySchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    category: { type: String, enum: BENEFICIARY_CATEGORIES, required: true },
    bankCode: { type: String, required: true, trim: true, maxlength: 20 },
    bankName: { type: String, required: true, trim: true, maxlength: 100 },
    accountNumberEncrypted: { type: String, required: true, select: false },
    accountNumberMasked: { type: String, required: true },
    accountName: { type: String, required: true, trim: true, maxlength: 120 },
    narration: { type: String, trim: true, maxlength: 120, default: null },
    providerRecipientCode: { type: String, default: null },
    currency: { type: String, default: CURRENCY_NGN },
    deletedAt: { type: Date, default: null, index: true }
  },
  { timestamps: true }
);

beneficiarySchema.index({ userId: 1, deletedAt: 1 });

export const Beneficiary =
  mongoose.models.Beneficiary || mongoose.model('Beneficiary', beneficiarySchema);
