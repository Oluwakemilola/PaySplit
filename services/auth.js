import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { LIMITS, NOTIFICATION_EVENTS, ROLES } from '../config/constants.js';
import { Session } from '../models/Session.js';
import { User } from '../models/User.js';
import { ApiError } from '../utils/ApiError.js';
import {
  constantTimeEqual,
  generateNumericOtp,
  generateOpaqueToken,
  sha256Hex
} from '../utils/crypto.js';
import {
  passwordResetTemplate,
  securityAlertTemplate,
  welcomeVerifyTemplate
} from './emailTemplates/index.js';

const BCRYPT_COST = 12;
const MAX_FAILED_LOGINS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;

function signAccessToken({ user, sessionId, env }) {
  return jwt.sign(
    {
      sub: String(user._id),
      role: user.role,
      sid: String(sessionId)
    },
    env.JWT_ACCESS_SECRET,
    { expiresIn: env.ACCESS_TOKEN_TTL }
  );
}

function sanitizeUser(user) {
  return {
    id: String(user._id),
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    role: user.role,
    emailVerified: user.emailVerified,
    kycStatus: user.kycStatus,
    country: user.country,
    phone: user.phone,
    employerName: user.employerName,
    monthlySalary: user.monthlySalary,
    expectedPayday: user.expectedPayday,
    createdAt: user.createdAt
  };
}

/**
 * Responsibility: Handle signup, OTP email verification, login lockout, JWT/refresh rotation, and password recovery.
 * Inputs: Request payloads, request metadata (ip, userAgent, requestId), and runtime env/providers.
 * Outputs: Sanitized user profiles, access/refresh token pairs, and verification/reset outcomes.
 * Dependencies: models/User.js, models/Session.js, services/audit.js, services/notification.js, bcrypt, jsonwebtoken.
 */
export function createAuthService({
  UserModel = User,
  SessionModel = Session,
  auditService,
  notificationService,
  emailProvider,
  env
}) {
  async function createSessionPair(user, reqMeta, familyId = crypto.randomUUID()) {
    const refreshToken = generateOpaqueToken(48);
    const expiresAt = new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
    const session = await SessionModel.create({
      userId: user._id,
      tokenHash: sha256Hex(refreshToken),
      familyId,
      ip: reqMeta.ip || null,
      userAgent: reqMeta.userAgent || null,
      expiresAt
    });
    const accessToken = signAccessToken({ user, sessionId: session._id, env });
    return { session, accessToken, refreshToken };
  }

  return {
    async signup({ firstName, lastName, email, password }, reqMeta = {}) {
      const normalizedEmail = email.trim().toLowerCase();
      const existing = await UserModel.findOne({ email: normalizedEmail }).lean();
      if (existing) {
        throw ApiError.conflict('An account with this email already exists', 'EMAIL_EXISTS');
      }

      // Passwords are never trimmed so intentional leading/trailing spaces are preserved.
      const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
      const otp = generateNumericOtp(LIMITS.OTP_LENGTH);
      const now = new Date();
      const expiresAt = new Date(now.getTime() + LIMITS.OTP_EXPIRY_MINUTES * 60 * 1000);

      let user;
      try {
        user = await UserModel.create({
          firstName: firstName.trim(),
          lastName: lastName.trim(),
          email: normalizedEmail,
          passwordHash,
          role: ROLES.USER,
          emailVerified: false,
          emailVerificationOtp: {
            codeHash: sha256Hex(otp),
            expiresAt,
            attempts: 0,
            lastSentAt: now
          }
        });
      } catch (err) {
        if (err?.code === 11000) {
          throw ApiError.conflict('An account with this email already exists', 'EMAIL_EXISTS');
        }
        throw err;
      }

      await notificationService.notify({
        user,
        event: NOTIFICATION_EVENTS.WELCOME_VERIFY,
        refId: `signup:${user._id}`,
        title: 'Verify your email address',
        message: 'Check your inbox for your 6-digit verification code.',
        mandatory: true,
        emailTemplate: welcomeVerifyTemplate({
          firstName: user.firstName,
          otp,
          expiresMinutes: LIMITS.OTP_EXPIRY_MINUTES
        })
      });

      await auditService.record({
        actorId: user._id,
        role: user.role,
        action: 'AUTH_SIGNUP',
        entity: 'User',
        entityId: user._id,
        ...reqMeta
      });

      return { user: sanitizeUser(user) };
    },

    async verifyEmail({ email, otp }, reqMeta = {}) {
      const normalizedEmail = email.trim().toLowerCase();
      const user = await UserModel.findOne({ email: normalizedEmail }).select('+emailVerificationOtp');
      if (!user) {
        throw ApiError.badRequest('Invalid or expired verification code', 'INVALID_OTP');
      }

      if (user.emailVerified) {
        return { user: sanitizeUser(user), alreadyVerified: true };
      }

      const token = user.emailVerificationOtp;
      if (!token?.codeHash || !token?.expiresAt || token.expiresAt <= new Date()) {
        throw ApiError.badRequest('Invalid or expired verification code', 'INVALID_OTP');
      }

      if (token.attempts >= LIMITS.OTP_MAX_ATTEMPTS) {
        throw ApiError.tooManyRequests(
          'Maximum verification attempts exceeded; request a new code',
          'OTP_ATTEMPTS_EXCEEDED'
        );
      }

      const candidateHash = sha256Hex(otp);
      if (!constantTimeEqual(candidateHash, token.codeHash)) {
        await UserModel.updateOne(
          { _id: user._id },
          { $inc: { 'emailVerificationOtp.attempts': 1 } }
        );
        throw ApiError.badRequest('Invalid or expired verification code', 'INVALID_OTP');
      }

      user.emailVerified = true;
      user.emailVerificationOtp = { codeHash: null, expiresAt: null, attempts: 0, lastSentAt: null };
      await user.save();

      await auditService.record({
        actorId: user._id,
        role: user.role,
        action: 'AUTH_EMAIL_VERIFIED',
        entity: 'User',
        entityId: user._id,
        ...reqMeta
      });

      return { user: sanitizeUser(user), alreadyVerified: false };
    },

    async resendVerification({ email }, reqMeta = {}) {
      const normalizedEmail = email.trim().toLowerCase();
      const user = await UserModel.findOne({ email: normalizedEmail }).select('+emailVerificationOtp');

      // Always return a generic success response so callers cannot enumerate registered emails.
      if (!user || user.emailVerified) {
        return { sent: true };
      }

      const otp = generateNumericOtp(LIMITS.OTP_LENGTH);
      const now = new Date();
      user.emailVerificationOtp = {
        codeHash: sha256Hex(otp),
        expiresAt: new Date(now.getTime() + LIMITS.OTP_EXPIRY_MINUTES * 60 * 1000),
        attempts: 0,
        lastSentAt: now
      };
      await user.save();

      const tpl = welcomeVerifyTemplate({
        firstName: user.firstName,
        otp,
        expiresMinutes: LIMITS.OTP_EXPIRY_MINUTES
      });
      await emailProvider.send({
        to: user.email,
        subject: tpl.subject,
        text: tpl.text,
        html: tpl.html
      });

      await auditService.record({
        actorId: user._id,
        role: user.role,
        action: 'AUTH_VERIFICATION_RESENT',
        entity: 'User',
        entityId: user._id,
        ...reqMeta
      });

      return { sent: true };
    },

    async login({ email, password }, reqMeta = {}) {
      const normalizedEmail = email.trim().toLowerCase();
      const user = await UserModel.findOne({ email: normalizedEmail }).select(
        '+passwordHash +failedLoginAttempts +lockUntil'
      );

      if (!user) {
        await auditService.record({
          role: 'ANONYMOUS',
          action: 'AUTH_LOGIN_FAILED',
          entity: 'User',
          meta: { reason: 'UNKNOWN_ACCOUNT' },
          ...reqMeta
        });
        throw ApiError.unauthorized('Invalid email or password', 'INVALID_CREDENTIALS');
      }

      const now = new Date();
      if (user.lockUntil && user.lockUntil > now) {
        await auditService.record({
          actorId: user._id,
          role: user.role,
          action: 'AUTH_LOGIN_LOCKED',
          entity: 'User',
          entityId: user._id,
          ...reqMeta
        });
        throw ApiError.tooManyRequests(
          'Account temporarily locked due to repeated failed logins',
          'ACCOUNT_LOCKED'
        );
      }

      const passwordMatches = await bcrypt.compare(password, user.passwordHash);
      if (!passwordMatches) {
        const nextAttempts = (user.failedLoginAttempts || 0) + 1;
        const lockUntil = nextAttempts >= MAX_FAILED_LOGINS ? new Date(Date.now() + LOCKOUT_MS) : null;
        await UserModel.updateOne(
          { _id: user._id },
          { $set: { failedLoginAttempts: nextAttempts, lockUntil } }
        );
        await auditService.record({
          actorId: user._id,
          role: user.role,
          action: 'AUTH_LOGIN_FAILED',
          entity: 'User',
          entityId: user._id,
          meta: { failedAttempts: nextAttempts, locked: Boolean(lockUntil) },
          ...reqMeta
        });
        throw ApiError.unauthorized('Invalid email or password', 'INVALID_CREDENTIALS');
      }

      if (user.failedLoginAttempts > 0 || user.lockUntil) {
        await UserModel.updateOne(
          { _id: user._id },
          { $set: { failedLoginAttempts: 0, lockUntil: null } }
        );
      }

      const { session, accessToken, refreshToken } = await createSessionPair(user, reqMeta);

      await notificationService.notify({
        user,
        event: NOTIFICATION_EVENTS.SECURITY_ALERT,
        refId: `login:${session._id}`,
        title: 'New sign-in to your account',
        message: `A new sign-in occurred at ${now.toISOString()}.`,
        mandatory: true,
        emailTemplate: securityAlertTemplate({
          firstName: user.firstName,
          summary: 'New sign-in to your PaySplit account',
          ip: reqMeta.ip,
          timestamp: now.toISOString()
        })
      });

      await auditService.record({
        actorId: user._id,
        role: user.role,
        action: 'AUTH_LOGIN',
        entity: 'Session',
        entityId: session._id,
        ...reqMeta
      });

      return {
        user: sanitizeUser(user),
        tokens: { accessToken, refreshToken }
      };
    },

    async refresh({ refreshToken }, reqMeta = {}) {
      const tokenHash = sha256Hex(refreshToken);
      const existingSession = await SessionModel.findOne({ tokenHash });

      if (!existingSession) {
        throw ApiError.unauthorized('Invalid or expired refresh token', 'INVALID_REFRESH_TOKEN');
      }

      // Reusing an already-rotated refresh token signals theft; revoke the entire token family.
      if (existingSession.revokedAt) {
        await SessionModel.updateMany(
          { familyId: existingSession.familyId, revokedAt: null },
          { $set: { revokedAt: new Date() } }
        );
        await auditService.record({
          actorId: existingSession.userId,
          action: 'AUTH_REFRESH_REUSE_DETECTED',
          entity: 'Session',
          entityId: existingSession._id,
          meta: { familyId: existingSession.familyId },
          ...reqMeta
        });
        throw ApiError.unauthorized('Invalid or expired refresh token', 'INVALID_REFRESH_TOKEN');
      }

      if (existingSession.expiresAt <= new Date()) {
        throw ApiError.unauthorized('Invalid or expired refresh token', 'INVALID_REFRESH_TOKEN');
      }

      // Claim the active session atomically so concurrent refresh calls cannot mint two tokens.
      const claimed = await SessionModel.findOneAndUpdate(
        { _id: existingSession._id, revokedAt: null },
        { $set: { revokedAt: new Date() } },
        { returnDocument: 'after' }
      );

      if (!claimed) {
        await SessionModel.updateMany(
          { familyId: existingSession.familyId, revokedAt: null },
          { $set: { revokedAt: new Date() } }
        );
        throw ApiError.unauthorized('Invalid or expired refresh token', 'INVALID_REFRESH_TOKEN');
      }

      const user = await UserModel.findById(existingSession.userId);
      if (!user) {
        throw ApiError.unauthorized('Invalid or expired refresh token', 'INVALID_REFRESH_TOKEN');
      }

      const { session: nextSession, accessToken, refreshToken: nextRefreshToken } =
        await createSessionPair(user, reqMeta, existingSession.familyId);

      await SessionModel.updateOne(
        { _id: existingSession._id },
        { $set: { replacedBySessionId: nextSession._id } }
      );

      await auditService.record({
        actorId: user._id,
        role: user.role,
        action: 'AUTH_REFRESH',
        entity: 'Session',
        entityId: nextSession._id,
        ...reqMeta
      });

      return {
        tokens: { accessToken, refreshToken: nextRefreshToken }
      };
    },

    async logout({ sessionId, userId, role }, reqMeta = {}) {
      await SessionModel.updateOne(
        { _id: sessionId, userId, revokedAt: null },
        { $set: { revokedAt: new Date() } }
      );

      await auditService.record({
        actorId: userId,
        role,
        action: 'AUTH_LOGOUT',
        entity: 'Session',
        entityId: sessionId,
        ...reqMeta
      });
    },

    async forgotPassword({ email }, reqMeta = {}) {
      const normalizedEmail = email.trim().toLowerCase();
      const user = await UserModel.findOne({ email: normalizedEmail }).select('+passwordResetOtp');

      if (!user) {
        return { sent: true };
      }

      const otp = generateNumericOtp(LIMITS.OTP_LENGTH);
      const now = new Date();
      user.passwordResetOtp = {
        codeHash: sha256Hex(otp),
        expiresAt: new Date(now.getTime() + LIMITS.OTP_EXPIRY_MINUTES * 60 * 1000),
        attempts: 0,
        lastSentAt: now
      };
      await user.save();

      const tpl = passwordResetTemplate({
        firstName: user.firstName,
        otp,
        expiresMinutes: LIMITS.OTP_EXPIRY_MINUTES
      });
      await emailProvider.send({
        to: user.email,
        subject: tpl.subject,
        text: tpl.text,
        html: tpl.html
      });

      await auditService.record({
        actorId: user._id,
        role: user.role,
        action: 'AUTH_FORGOT_PASSWORD',
        entity: 'User',
        entityId: user._id,
        ...reqMeta
      });

      return { sent: true };
    },

    async resetPassword({ email, otp, newPassword }, reqMeta = {}) {
      const normalizedEmail = email.trim().toLowerCase();
      const user = await UserModel.findOne({ email: normalizedEmail }).select(
        '+passwordHash +passwordResetOtp'
      );
      if (!user) {
        throw ApiError.badRequest('Invalid or expired password reset code', 'INVALID_OTP');
      }

      const token = user.passwordResetOtp;
      if (!token?.codeHash || !token?.expiresAt || token.expiresAt <= new Date()) {
        throw ApiError.badRequest('Invalid or expired password reset code', 'INVALID_OTP');
      }

      if (token.attempts >= LIMITS.OTP_MAX_ATTEMPTS) {
        throw ApiError.tooManyRequests(
          'Maximum reset attempts exceeded; request a new code',
          'OTP_ATTEMPTS_EXCEEDED'
        );
      }

      if (!constantTimeEqual(sha256Hex(otp), token.codeHash)) {
        await UserModel.updateOne({ _id: user._id }, { $inc: { 'passwordResetOtp.attempts': 1 } });
        throw ApiError.badRequest('Invalid or expired password reset code', 'INVALID_OTP');
      }

      user.passwordHash = await bcrypt.hash(newPassword, BCRYPT_COST);
      user.passwordResetOtp = { codeHash: null, expiresAt: null, attempts: 0, lastSentAt: null };
      user.failedLoginAttempts = 0;
      user.lockUntil = null;
      await user.save();

      const now = new Date();
      await SessionModel.updateMany(
        { userId: user._id, revokedAt: null },
        { $set: { revokedAt: now } }
      );

      await notificationService.notify({
        user,
        event: NOTIFICATION_EVENTS.SECURITY_ALERT,
        refId: `pwd-reset:${now.getTime()}`,
        title: 'Your password was reset',
        message: 'Your PaySplit password was reset and all active sessions were signed out.',
        mandatory: true,
        emailTemplate: securityAlertTemplate({
          firstName: user.firstName,
          summary: 'Your PaySplit password was reset',
          ip: reqMeta.ip,
          timestamp: now.toISOString()
        })
      });

      await auditService.record({
        actorId: user._id,
        role: user.role,
        action: 'AUTH_PASSWORD_RESET',
        entity: 'User',
        entityId: user._id,
        ...reqMeta
      });
    },

    async changePassword({ userId, currentPassword, newPassword }, reqMeta = {}) {
      const user = await UserModel.findById(userId).select('+passwordHash');
      if (!user) {
        throw ApiError.notFound('User not found', 'USER_NOT_FOUND');
      }

      const matches = await bcrypt.compare(currentPassword, user.passwordHash);
      if (!matches) {
        throw ApiError.unauthorized('Current password is incorrect', 'INVALID_CREDENTIALS');
      }

      if (currentPassword === newPassword) {
        throw ApiError.badRequest(
          'New password must differ from current password',
          'PASSWORD_UNCHANGED'
        );
      }

      user.passwordHash = await bcrypt.hash(newPassword, BCRYPT_COST);
      await user.save();

      const now = new Date();
      await SessionModel.updateMany(
        { userId: user._id, revokedAt: null },
        { $set: { revokedAt: now } }
      );

      await notificationService.notify({
        user,
        event: NOTIFICATION_EVENTS.SECURITY_ALERT,
        refId: `pwd-change:${now.getTime()}`,
        title: 'Your password was changed',
        message: 'Your PaySplit password was changed and active sessions were signed out.',
        mandatory: true,
        emailTemplate: securityAlertTemplate({
          firstName: user.firstName,
          summary: 'Your PaySplit password was changed',
          ip: reqMeta.ip,
          timestamp: now.toISOString()
        })
      });

      await auditService.record({
        actorId: user._id,
        role: user.role,
        action: 'AUTH_PASSWORD_CHANGED',
        entity: 'User',
        entityId: user._id,
        ...reqMeta
      });
    }
  };
}
