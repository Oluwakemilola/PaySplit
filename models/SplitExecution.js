import mongoose from 'mongoose';
import {
  CURRENCY_NGN,
  SPLIT_EXECUTION_STATUSES,
  SPLIT_TRIGGER_TYPES
} from '../config/constants.js';

const splitExecutionSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    salaryPaymentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SalaryPayment',
      required: true,
      unique: true
    },
    trigger: { type: String, enum: Object.values(SPLIT_TRIGGER_TYPES), required: true },
    salaryAmount: { type: Number, required: true },
    totalAllocated: { type: Number, required: true },
    totalWalletAllocated: { type: Number, required: true },
    totalBeneficiaryAllocated: { type: Number, required: true },
    remainder: { type: Number, required: true },
    status: {
      type: String,
      enum: Object.values(SPLIT_EXECUTION_STATUSES),
      required: true,
      index: true
    },
    currency: { type: String, default: CURRENCY_NGN, required: true }
  },
  { timestamps: true }
);

splitExecutionSchema.index({ userId: 1, createdAt: -1 });

export const SplitExecution =
  mongoose.models.SplitExecution || mongoose.model('SplitExecution', splitExecutionSchema);
