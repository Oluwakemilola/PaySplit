import mongoose from 'mongoose';
import {
  ALLOCATION_TYPES,
  DESTINATION_TYPES,
  EXECUTION_ITEM_STATUSES
} from '../config/constants.js';

const executionItemSchema = new mongoose.Schema(
  {
    executionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SplitExecution',
      required: true,
      index: true
    },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    ruleId: { type: mongoose.Schema.Types.ObjectId, ref: 'SplitRule', required: true },
    // Snapshot rule fields so historical execution breakdowns survive edits or deletes.
    ruleName: { type: String, required: true },
    destinationType: { type: String, enum: Object.values(DESTINATION_TYPES), required: true },
    destinationId: { type: mongoose.Schema.Types.ObjectId, required: true },
    destinationName: { type: String, default: null },
    allocationType: { type: String, enum: Object.values(ALLOCATION_TYPES), required: true },
    value: { type: Number, required: true },
    priority: { type: Number, required: true },
    requested: { type: Number, required: true },
    allocated: { type: Number, required: true },
    availableAtEvaluation: { type: Number, required: true },
    status: { type: String, enum: Object.values(EXECUTION_ITEM_STATUSES), required: true },
    reason: { type: String, default: null }
  },
  { timestamps: true }
);

executionItemSchema.index({ executionId: 1, ruleId: 1 }, { unique: true });

export const ExecutionItem =
  mongoose.models.ExecutionItem || mongoose.model('ExecutionItem', executionItemSchema);
