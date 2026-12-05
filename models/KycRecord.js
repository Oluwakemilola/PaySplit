import mongoose from 'mongoose';
import { KYC_ID_TYPES, KYC_STATUSES } from '../config/constants.js';

const kycRecordSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    country: { type: String, required: true, uppercase: true, maxlength: 2 },
    provider: { type: String, required: true, uppercase: true },
    idType: { type: String, enum: Object.values(KYC_ID_TYPES), required: true },
    idNumberEncrypted: { type: String, required: true, select: false },
    idNumberMasked: { type: String, required: true },
    identityStatus: { type: String, enum: ['PENDING', 'VERIFIED', 'FAILED'], default: 'PENDING' },
    livenessStatus: { type: String, enum: ['PENDING', 'VERIFIED', 'FAILED'], default: 'PENDING' },
    status: {
      type: String,
      enum: Object.values(KYC_STATUSES),
      default: KYC_STATUSES.NOT_STARTED,
      index: true
    },
    providerRef: { type: String, default: null },
    verifiedName: {
      firstName: { type: String, default: null },
      lastName: { type: String, default: null }
    },
    livenessScore: { type: Number, default: null },
    failureReason: { type: String, default: null },
    submittedAt: { type: Date, default: null },
    verifiedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

export const KycRecord = mongoose.models.KycRecord || mongoose.model('KycRecord', kycRecordSchema);
