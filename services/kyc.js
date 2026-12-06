import { KYC_STATUSES, NOTIFICATION_EVENTS, getTierLimits } from '../config/constants.js';
import { KycRecord } from '../models/KycRecord.js';
import { User } from '../models/User.js';
import { selectKycProvider } from '../providers/kyc/index.js';
import { ApiError } from '../utils/ApiError.js';
import { decryptSensitive, encryptSensitive, maskLast4 } from '../utils/crypto.js';
import { kycResultTemplate } from './emailTemplates/index.js';

function nextStepForKyc(record, user) {
  if (!user.emailVerified) {
    return 'VERIFY_EMAIL';
  }
  if (!user.country || !user.phone) {
    return 'COMPLETE_PROFILE';
  }
  if (!record || record.identityStatus !== 'VERIFIED') {
    return 'SUBMIT_IDENTITY';
  }
  if (record.livenessStatus !== 'VERIFIED') {
    return 'SUBMIT_LIVENESS';
  }
  if (record.status === KYC_STATUSES.APPROVED) {
    return 'PROVISION_SALARY_ACCOUNT';
  }
  return 'REVIEW_KYC_STATUS';
}

function sanitizeKycRecord(record, user, env) {
  if (!record) {
    return {
      status: user.kycStatus,
      idType: null,
      idNumberMasked: null,
      identityStatus: 'PENDING',
      livenessStatus: 'PENDING',
      verifiedName: null,
      failureReason: null,
      limits: getTierLimits(user.kycStatus, env),
      nextStep: nextStepForKyc(null, user)
    };
  }

  return {
    id: String(record._id),
    country: record.country,
    provider: record.provider,
    idType: record.idType,
    idNumberMasked: record.idNumberMasked,
    identityStatus: record.identityStatus,
    livenessStatus: record.livenessStatus,
    status: record.status,
    verifiedName: record.verifiedName || null,
    livenessScore: record.livenessScore ?? null,
    failureReason: record.failureReason || null,
    submittedAt: record.submittedAt,
    verifiedAt: record.verifiedAt,
    limits: getTierLimits(record.status, env),
    nextStep: nextStepForKyc(record, user)
  };
}

/**
 * Responsibility: Orchestrate regional KYC identity verification, liveness verification, and webhook updates.
 * Inputs: Authenticated userId, BVN/NIN or liveness payloads, request metadata, and VerificationProvider port.
 * Outputs: Sanitized KycRecord status (encrypted BVN/NIN never returned or logged).
 * Dependencies: models/KycRecord.js, models/User.js, providers/kyc/index.js, services/audit.js, services/notification.js.
 */
export function createKycService({
  KycRecordModel = KycRecord,
  UserModel = User,
  auditService,
  notificationService,
  env,
  customKycAdapters = {}
}) {
  return {
    async submitIdentity({ userId, idType, idNumber }, reqMeta = {}) {
      const user = await UserModel.findById(userId);
      if (!user) {
        throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
      }
      if (!user.emailVerified) {
        throw ApiError.forbidden('Verify your email address first', 'EMAIL_NOT_VERIFIED');
      }
      if (!user.country || !user.phone) {
        throw ApiError.unprocessable(
          'Complete your country and phone profile before starting KYC',
          'PROFILE_INCOMPLETE'
        );
      }
      if (user.kycStatus === KYC_STATUSES.APPROVED) {
        const existing = await KycRecordModel.findOne({ userId });
        return sanitizeKycRecord(existing, user, env);
      }

      const provider = selectKycProvider(user.country, { env, customAdapters: customKycAdapters });
      const result = await provider.startKyc({ idType, idNumber, user });

      const now = new Date();
      const identityStatus = result.identityVerified ? 'VERIFIED' : 'FAILED';
      const overallStatus = result.identityVerified ? KYC_STATUSES.IN_PROGRESS : result.status;
      const masked = maskLast4(idNumber);
      const encrypted = encryptSensitive(idNumber, env.ENCRYPTION_KEY);

      const record = await KycRecordModel.findOneAndUpdate(
        { userId },
        {
          $set: {
            userId,
            country: user.country,
            provider: result.provider,
            idType,
            idNumberEncrypted: encrypted,
            idNumberMasked: masked,
            identityStatus,
            livenessStatus: 'PENDING',
            status: overallStatus,
            providerRef: result.providerRef,
            verifiedName: result.verifiedName || { firstName: null, lastName: null },
            failureReason: result.reason || null,
            submittedAt: now,
            verifiedAt: null
          }
        },
        { upsert: true, returnDocument: 'after', runValidators: true }
      );

      user.kycStatus = overallStatus;
      await user.save();

      await auditService.record({
        actorId: user._id,
        role: user.role,
        action: 'KYC_IDENTITY_SUBMITTED',
        entity: 'KycRecord',
        entityId: record._id,
        meta: { idType, idNumberMasked: masked, identityStatus, status: overallStatus },
        ...reqMeta
      });

      return sanitizeKycRecord(record, user, env);
    },

    async confirmIdentity({ userId, code }, reqMeta = {}) {
      const user = await UserModel.findById(userId);
      if (!user) {
        throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
      }
      const record = await KycRecordModel.findOne({ userId });
      if (!record) {
        throw ApiError.unprocessable('Submit identity details before confirming', 'KYC_NOT_STARTED');
      }

      const provider = selectKycProvider(user.country, { env, customAdapters: customKycAdapters });
      if (typeof provider.confirmIdentity !== 'function') {
        throw ApiError.unprocessable(
          'Your current verification provider does not require a confirmation code step',
          'KYC_CONFIRM_NOT_REQUIRED'
        );
      }

      const result = await provider.confirmIdentity({ code, providerRef: record.providerRef, user });
      record.identityStatus = result.identityVerified ? 'VERIFIED' : 'FAILED';
      record.status = result.identityVerified ? KYC_STATUSES.IN_PROGRESS : result.status;
      record.failureReason = result.reason || null;
      await record.save();

      user.kycStatus = record.status;
      await user.save();

      await auditService.record({
        actorId: user._id,
        role: user.role,
        action: 'KYC_IDENTITY_CONFIRMED',
        entity: 'KycRecord',
        entityId: record._id,
        meta: { status: record.status },
        ...reqMeta
      });

      return sanitizeKycRecord(record, user, env);
    },

    async submitLiveness({ userId, image }, reqMeta = {}) {
      const user = await UserModel.findById(userId);
      if (!user) {
        throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
      }
      if (!user.emailVerified) {
        throw ApiError.forbidden('Verify your email address first', 'EMAIL_NOT_VERIFIED');
      }

      const record = await KycRecordModel.findOne({ userId }).select('+idNumberEncrypted');
      if (!record || record.identityStatus !== 'VERIFIED') {
        throw ApiError.unprocessable(
          'Complete identity verification before submitting liveness',
          'KYC_IDENTITY_REQUIRED'
        );
      }

      if (record.status === KYC_STATUSES.APPROVED) {
        return sanitizeKycRecord(record, user, env);
      }

      const provider = selectKycProvider(user.country, { env, customAdapters: customKycAdapters });
      const idNumber = decryptSensitive(record.idNumberEncrypted, env.ENCRYPTION_KEY);
      const result = await provider.submitLiveness({ image, idType: record.idType, idNumber, user });

      // Overall KYC becomes APPROVED only after both identity and liveness pass.
      const livenessStatus = result.livenessVerified ? 'VERIFIED' : 'FAILED';
      const overallStatus =
        record.identityStatus === 'VERIFIED' && result.livenessVerified
          ? KYC_STATUSES.APPROVED
          : result.status;

      record.livenessStatus = livenessStatus;
      record.status = overallStatus;
      record.livenessScore = result.livenessScore ?? null;
      record.providerRef = result.providerRef || record.providerRef;
      record.failureReason = result.reason || null;
      if (overallStatus === KYC_STATUSES.APPROVED) {
        record.verifiedAt = new Date();
      }
      await record.save();

      user.kycStatus = overallStatus;
      await user.save();

      await notificationService.notify({
        user,
        event: NOTIFICATION_EVENTS.KYC_RESULT,
        refId: `kyc:${record._id}:${overallStatus}:${Date.now()}`,
        title: `KYC verification ${overallStatus.toLowerCase().replace(/_/g, ' ')}`,
        message:
          overallStatus === KYC_STATUSES.APPROVED
            ? 'Your identity verification is approved. You can now provision your salary account.'
            : record.failureReason || 'Your KYC status has been updated.',
        mandatory: true,
        emailTemplate: kycResultTemplate({
          firstName: user.firstName,
          status: overallStatus,
          reason: record.failureReason
        })
      });

      await auditService.record({
        actorId: user._id,
        role: user.role,
        action: 'KYC_LIVENESS_SUBMITTED',
        entity: 'KycRecord',
        entityId: record._id,
        meta: { livenessStatus, status: overallStatus },
        ...reqMeta
      });

      return sanitizeKycRecord(record, user, env);
    },

    async getStatus(userId) {
      const user = await UserModel.findById(userId).lean();
      if (!user) {
        throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
      }
      const record = await KycRecordModel.findOne({ userId }).lean();
      return sanitizeKycRecord(record, user, env);
    },

    async handleWebhook({ providerName, rawBody, headers, payload }) {
      const normalizedProvider = String(providerName || '').trim().toUpperCase();
      if (normalizedProvider !== 'QOREID') {
        throw ApiError.notFound('Unsupported KYC webhook provider', 'UNSUPPORTED_WEBHOOK_PROVIDER');
      }

      const provider = selectKycProvider('NG', { env, customAdapters: customKycAdapters });
      if (!provider.verifyWebhookSignature(rawBody, headers)) {
        throw ApiError.unauthorized('Invalid KYC webhook signature', 'INVALID_WEBHOOK_SIGNATURE');
      }

      const parsed = provider.parseWebhook(payload);
      if (!parsed.providerRef) {
        return { processed: false, reason: 'MISSING_REFERENCE' };
      }

      const record = await KycRecordModel.findOne({ providerRef: parsed.providerRef });
      if (!record) {
        return { processed: false, reason: 'RECORD_NOT_FOUND' };
      }

      // Do not regress an already approved record unless provider flags re-verification.
      if (
        record.status === KYC_STATUSES.APPROVED &&
        parsed.status !== KYC_STATUSES.REVERIFICATION_REQUIRED
      ) {
        return { processed: true, ignored: true };
      }

      const nextLiveness = parsed.livenessVerified ? 'VERIFIED' : 'FAILED';
      const nextStatus =
        record.identityStatus === 'VERIFIED' && nextLiveness === 'VERIFIED'
          ? parsed.status
          : parsed.status === KYC_STATUSES.APPROVED
            ? KYC_STATUSES.IN_PROGRESS
            : parsed.status;

      record.livenessStatus = nextLiveness;
      record.livenessScore = parsed.livenessScore ?? record.livenessScore;
      record.status = nextStatus;
      record.failureReason = parsed.reason || null;
      if (nextStatus === KYC_STATUSES.APPROVED && !record.verifiedAt) {
        record.verifiedAt = new Date();
      }
      await record.save();

      const user = await UserModel.findByIdAndUpdate(
        record.userId,
        { $set: { kycStatus: nextStatus } },
        { returnDocument: 'after' }
      );

      if (user) {
        await notificationService.notify({
          user,
          event: NOTIFICATION_EVENTS.KYC_RESULT,
          refId: `kyc-wh:${parsed.eventId || record._id}:${nextStatus}`,
          title: `KYC status updated: ${nextStatus}`,
          message: record.failureReason || `Your KYC status is now ${nextStatus}.`,
          mandatory: true,
          emailTemplate: kycResultTemplate({
            firstName: user.firstName,
            status: nextStatus,
            reason: record.failureReason
          })
        });
      }

      return { processed: true, status: nextStatus };
    }
  };
}
