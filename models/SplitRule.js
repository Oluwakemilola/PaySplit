import mongoose from 'mongoose';
import {
  ALLOCATION_TYPES,
  DESTINATION_TYPES,
  LIMITS,
  SPLIT_RULE_STATUSES
} from '../config/constants.js';

const splitRuleSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    destinationType: { type: String, enum: Object.values(DESTINATION_TYPES), required: true },
    destinationId: { type: mongoose.Schema.Types.ObjectId, required: true },
    allocationType: { type: String, enum: Object.values(ALLOCATION_TYPES), required: true },
    value: { type: Number, required: true },
    priority: {
      type: Number,
      required: true,
      min: LIMITS.PRIORITY_MIN,
      max: LIMITS.PRIORITY_MAX
    },
    status: {
      type: String,
      enum: Object.values(SPLIT_RULE_STATUSES),
      default: SPLIT_RULE_STATUSES.DRAFT,
      index: true
    },
    deletedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

// Enforces at most one live rule per destination while allowing re-creation after soft-delete.
splitRuleSchema.index(
  { userId: 1, destinationType: 1, destinationId: 1 },
  { unique: true, partialFilterExpression: { deletedAt: null } }
);
splitRuleSchema.index({ userId: 1, status: 1, deletedAt: 1, priority: 1, createdAt: 1 });

export const SplitRule =
  mongoose.models.SplitRule || mongoose.model('SplitRule', splitRuleSchema);
