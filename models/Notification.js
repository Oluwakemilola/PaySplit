import mongoose from 'mongoose';
import { NOTIFICATION_EVENTS } from '../config/constants.js';

const notificationSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    event: { type: String, enum: Object.values(NOTIFICATION_EVENTS), required: true },
    refId: { type: String, required: true },
    title: { type: String, required: true, maxlength: 160 },
    message: { type: String, required: true, maxlength: 1000 },
    channel: { type: String, enum: ['IN_APP', 'EMAIL', 'BOTH'], default: 'BOTH' },
    readAt: { type: Date, default: null },
    emailSentAt: { type: Date, default: null },
    meta: { type: mongoose.Schema.Types.Mixed, default: {} }
  },
  { timestamps: true }
);

// Guarantees the same event/reference combination never notifies a user twice even under retries.
notificationSchema.index({ userId: 1, event: 1, refId: 1 }, { unique: true });

export const Notification =
  mongoose.models.Notification || mongoose.model('Notification', notificationSchema);
