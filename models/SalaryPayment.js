import mongoose from 'mongoose';
import {
  CURRENCY_NGN,
  SALARY_PAYMENT_SOURCES,
  SALARY_PAYMENT_STATUSES
} from '../config/constants.js';

const salaryPaymentSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    salaryAccountId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SalaryAccount',
      required: true
    },
    provider: { type: String, required: true, uppercase: true, default: 'PAYSTACK' },
    providerReference: { type: String, required: true, unique: true },
    amount: { type: Number, required: true },
    currency: { type: String, default: CURRENCY_NGN, required: true },
    status: {
      type: String,
      enum: Object.values(SALARY_PAYMENT_STATUSES),
      default: SALARY_PAYMENT_STATUSES.RECEIVED,
      index: true
    },
    blockedReason: { type: String, default: null },
    source: {
      type: String,
      enum: Object.values(SALARY_PAYMENT_SOURCES),
      default: SALARY_PAYMENT_SOURCES.PROVIDER
    },
    adminId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    receivedAt: { type: Date, default: Date.now },
    processedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

salaryPaymentSchema.index({ userId: 1, createdAt: -1 });

export const SalaryPayment =
  mongoose.models.SalaryPayment || mongoose.model('SalaryPayment', salaryPaymentSchema);
