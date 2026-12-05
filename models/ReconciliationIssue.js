import mongoose from 'mongoose';

const reconciliationIssueSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: [
        'GLOBAL_TRIAL_BALANCE_MISMATCH',
        'NEGATIVE_USER_BALANCE',
        'MISSING_SETTLE_JOURNAL',
        'PROVIDER_TRANSFER_MISMATCH',
        'PAYMENT_ALLOCATION_MISMATCH'
      ],
      required: true,
      index: true
    },
    severity: { type: String, enum: ['HIGH', 'CRITICAL'], default: 'CRITICAL' },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    entity: { type: String, required: true },
    entityId: { type: String, required: true },
    details: { type: mongoose.Schema.Types.Mixed, default: {} },
    status: { type: String, enum: ['OPEN', 'RESOLVED'], default: 'OPEN', index: true },
    detectedAt: { type: Date, default: Date.now },
    resolvedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

reconciliationIssueSchema.index(
  { type: 1, entityId: 1 },
  { unique: true, partialFilterExpression: { status: 'OPEN' } }
);

export const ReconciliationIssue =
  mongoose.models.ReconciliationIssue ||
  mongoose.model('ReconciliationIssue', reconciliationIssueSchema);
