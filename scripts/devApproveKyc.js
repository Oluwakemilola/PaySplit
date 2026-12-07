import { KYC_STATUSES } from '../config/constants.js';
import { loadEnv } from '../config/env.js';
import { connectDatabase, disconnectDatabase } from '../database/mongodb.js';
import { AuditLog } from '../models/AuditLog.js';
import { KycRecord } from '../models/KycRecord.js';
import { User } from '../models/User.js';
import { encryptSensitive } from '../utils/crypto.js';

async function approveKyc(email) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('dev:approve-kyc is disabled when NODE_ENV=production');
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Usage: npm run dev:approve-kyc -- <email>');
  }

  console.warn('WARNING: This is a test aid; it does not perform real identity or liveness verification.');
  const env = loadEnv();
  if (env.NODE_ENV === 'production') {
    throw new Error('dev:approve-kyc is disabled when NODE_ENV=production');
  }

  await connectDatabase(env.MONGODB_URI);
  try {
    const user = await User.findOne({ email: email.trim().toLowerCase() });
    if (!user) {
      throw new Error(`No user found for ${email.trim().toLowerCase()}`);
    }

    const now = new Date();
    const record = await KycRecord.findOneAndUpdate(
      { userId: user._id },
      {
        $set: {
          provider: 'DEV_APPROVED',
          identityStatus: 'VERIFIED',
          livenessStatus: 'VERIFIED',
          status: KYC_STATUSES.APPROVED,
          providerRef: `dev-approved:${user._id}`,
          livenessScore: null,
          failureReason: null,
          verifiedAt: now
        },
        $setOnInsert: {
          userId: user._id,
          country: user.country || 'NG',
          idType: 'BVN',
          idNumberEncrypted: encryptSensitive('DEV_APPROVED', env.ENCRYPTION_KEY),
          idNumberMasked: 'DEV-APPROVED',
          submittedAt: now
        }
      },
      { upsert: true, returnDocument: 'after', runValidators: true }
    );

    user.kycStatus = KYC_STATUSES.APPROVED;
    await user.save();
    await AuditLog.create({
      role: 'SYSTEM',
      action: 'DEV_KYC_APPROVED',
      entity: 'KycRecord',
      entityId: String(record._id),
      meta: {
        userId: String(user._id),
        email: user.email,
        provider: 'DEV_APPROVED',
        identityStatus: 'VERIFIED',
        livenessStatus: 'VERIFIED',
        status: KYC_STATUSES.APPROVED
      }
    });

    console.log(`KYC marked APPROVED for ${user.email} (dev-approved identity and liveness).`);
  } finally {
    await disconnectDatabase();
  }
}

approveKyc(process.argv[2]).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
