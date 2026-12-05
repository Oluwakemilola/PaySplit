import mongoose from 'mongoose';
import { CURRENCY_NGN } from '../config/constants.js';

const adminPayinRunSchema = new mongoose.Schema(
  {
    adminId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    salaryAccountId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SalaryAccount',
      required: true
    },
    amount: { type: Number, required: true },
    currency: { type: String, default: CURRENCY_NGN, required: true },
    provider: { type: String, default: 'PAYSTACK', uppercase: true },
    providerReference: { type: String, required: true, unique: true },
    authorizationUrl: { type: String, default: null },
    status: {
      type: String,
      enum: ['PENDING', 'PROCESSED', 'FAILED'],
      default: 'PENDING',
      index: true
    },
    salaryPaymentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SalaryPayment',
      default: null
    },
    executionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SplitExecution',
      default: null
    },
    failureReason: { type: String, default: null },
    confirmedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

adminPayinRunSchema.index({ createdAt: -1 });

export const AdminPayinRun =
  mongoose.models.AdminPayinRun || mongoose.model('AdminPayinRun', adminPayinRunSchema);
