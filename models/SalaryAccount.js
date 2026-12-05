import mongoose from 'mongoose';
import { CURRENCY_NGN, SALARY_ACCOUNT_STATUSES } from '../config/constants.js';

const salaryAccountSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    provider: { type: String, required: true, uppercase: true, default: 'PAYSTACK' },
    providerCustomerCode: { type: String, required: true },
    providerAccountId: { type: String, default: null },
    accountName: { type: String, default: null },
    accountNumber: { type: String, default: null, index: true },
    bankName: { type: String, default: null },
    bankSlug: { type: String, default: null },
    currency: { type: String, default: CURRENCY_NGN },
    status: {
      type: String,
      enum: Object.values(SALARY_ACCOUNT_STATUSES),
      default: SALARY_ACCOUNT_STATUSES.PENDING,
      index: true
    },
    failureReason: { type: String, default: null },
    nextStep: { type: String, default: null }
  },
  { timestamps: true }
);

export const SalaryAccount =
  mongoose.models.SalaryAccount || mongoose.model('SalaryAccount', salaryAccountSchema);
