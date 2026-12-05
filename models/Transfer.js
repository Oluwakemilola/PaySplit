import mongoose from 'mongoose';
import { CURRENCY_NGN, TRANSFER_STATUSES } from '../config/constants.js';

const transferSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    salaryPaymentId: { type: mongoose.Schema.Types.ObjectId, ref: 'SalaryPayment', required: true },
    executionId: { type: mongoose.Schema.Types.ObjectId, ref: 'SplitExecution', required: true, index: true },
    executionItemId: { type: mongoose.Schema.Types.ObjectId, ref: 'ExecutionItem', required: true, index: true },
    beneficiaryId: { type: mongoose.Schema.Types.ObjectId, ref: 'Beneficiary', required: true, index: true },
    attempt: { type: Number, required: true, min: 1 },
    reference: { type: String, required: true, unique: true },
    provider: { type: String, required: true, uppercase: true, default: 'PAYSTACK' },
    providerTransferCode: { type: String, default: null },
    amount: { type: Number, required: true },
    currency: { type: String, default: CURRENCY_NGN, required: true },
    status: {
      type: String,
      enum: Object.values(TRANSFER_STATUSES),
      default: TRANSFER_STATUSES.PENDING,
      index: true
    },
    failureReason: { type: String, default: null },
    providerRespondedAt: { type: Date, default: null },
    settledAt: { type: Date, default: null },
    reversedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

transferSchema.index({ executionItemId: 1, attempt: 1 }, { unique: true });
transferSchema.index({ userId: 1, createdAt: -1 });

export const Transfer = mongoose.models.Transfer || mongoose.model('Transfer', transferSchema);
