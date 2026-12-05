import mongoose from 'mongoose';
import { KYC_STATUSES, ROLES } from '../config/constants.js';

const otpTokenSchema = new mongoose.Schema(
  {
    codeHash: { type: String, default: null },
    expiresAt: { type: Date, default: null },
    attempts: { type: Number, default: 0 },
    lastSentAt: { type: Date, default: null }
  },
  { _id: false }
);

const notificationPrefsSchema = new mongoose.Schema(
  {
    emailSplits: { type: Boolean, default: true },
    emailReceipts: { type: Boolean, default: true },
    emailReminders: { type: Boolean, default: true },
    emailMonthlySummary: { type: Boolean, default: true }
  },
  { _id: false }
);

const userSchema = new mongoose.Schema(
  {
    firstName: { type: String, required: true, trim: true, maxlength: 80 },
    lastName: { type: String, required: true, trim: true, maxlength: 80 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254 },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: Object.values(ROLES), default: ROLES.USER, index: true },
    emailVerified: { type: Boolean, default: false },
    emailVerificationOtp: { type: otpTokenSchema, default: () => ({}), select: false },
    passwordResetOtp: { type: otpTokenSchema, default: () => ({}), select: false },
    failedLoginAttempts: { type: Number, default: 0, select: false },
    lockUntil: { type: Date, default: null, select: false },
    country: { type: String, uppercase: true, trim: true, default: null, maxlength: 2 },
    phone: { type: String, trim: true, default: null, maxlength: 24 },
    employerName: { type: String, trim: true, default: null, maxlength: 120 },
    monthlySalary: { type: Number, default: null },
    expectedPayday: { type: Number, min: 1, max: 31, default: null },
    kycStatus: {
      type: String,
      enum: Object.values(KYC_STATUSES),
      default: KYC_STATUSES.NOT_STARTED,
      index: true
    },
    notificationPreferences: { type: notificationPrefsSchema, default: () => ({}) }
  },
  { timestamps: true }
);

export const User = mongoose.models.User || mongoose.model('User', userSchema);
