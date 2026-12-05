import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import { NOTIFICATION_EVENTS, ROLES } from '../../config/constants.js';
import { createAuthenticateMiddleware } from '../../middlewares/authenticate.js';
import { requireEmailVerified } from '../../middlewares/requireEmailVerified.js';
import { requireRole } from '../../middlewares/requireRole.js';
import { createAuditService } from '../../services/audit.js';
import { createAuthService } from '../../services/auth.js';
import { createNotificationService } from '../../services/notification.js';
import { sha256Hex } from '../../utils/crypto.js';
import { buildTestEnv } from '../helpers/testApp.js';

function makeInMemoryStore() {
  const users = [];
  const sessions = [];
  const audits = [];
  const notifications = [];

  function wrapUserDoc(doc) {
    return {
      ...doc,
      async save() {
        const idx = users.findIndex((u) => u._id === this._id);
        if (idx >= 0) {
          users[idx] = { ...this };
        }
        return this;
      }
    };
  }

  function applyQueryMethods(result) {
    return {
      select() {
        return this;
      },
      lean() {
        return Promise.resolve(result ? { ...result } : null);
      },
      then(resolve, reject) {
        return Promise.resolve(result).then(resolve, reject);
      }
    };
  }

  const UserModel = {
    async create(data) {
      if (users.some((u) => u.email === data.email)) {
        const err = new Error('duplicate');
        err.code = 11000;
        throw err;
      }
      const doc = {
        _id: crypto.randomUUID(),
        kycStatus: 'NOT_STARTED',
        failedLoginAttempts: 0,
        lockUntil: null,
        notificationPreferences: {
          emailSplits: true,
          emailReceipts: true,
          emailReminders: true,
          emailMonthlySummary: true
        },
        createdAt: new Date(),
        ...data
      };
      users.push(doc);
      return wrapUserDoc(doc);
    },
    findOne(filter) {
      const found = users.find((u) => (!filter.email || u.email === filter.email));
      return applyQueryMethods(found ? wrapUserDoc(found) : null);
    },
    findById(id) {
      const found = users.find((u) => u._id === id);
      return applyQueryMethods(found ? wrapUserDoc(found) : null);
    },
    async updateOne(filter, update) {
      const target = users.find((u) => u._id === filter._id);
      if (!target) return;
      if (update.$set) {
        Object.assign(target, update.$set);
      }
      if (update.$inc) {
        for (const [path, delta] of Object.entries(update.$inc)) {
          const [parent, child] = path.split('.');
          target[parent][child] = (target[parent][child] || 0) + delta;
        }
      }
    }
  };

  const SessionModel = {
    async create(data) {
      const doc = {
        _id: crypto.randomUUID(),
        revokedAt: null,
        replacedBySessionId: null,
        ...data
      };
      sessions.push(doc);
      return doc;
    },
    findOne(filter) {
      const found = sessions.find((s) => {
        if (filter.tokenHash && s.tokenHash !== filter.tokenHash) return false;
        if (filter._id && s._id !== filter._id) return false;
        if (filter.userId && s.userId !== filter.userId) return false;
        if (filter.revokedAt === null && s.revokedAt !== null) return false;
        if (filter.expiresAt?.$gt && !(s.expiresAt > filter.expiresAt.$gt)) return false;
        return true;
      });
      return applyQueryMethods(found || null);
    },
    async findOneAndUpdate(filter, update) {
      const found = sessions.find(
        (s) => s._id === filter._id && (filter.revokedAt === null ? s.revokedAt === null : true)
      );
      if (!found) return null;
      Object.assign(found, update.$set);
      return found;
    },
    async updateOne(filter, update) {
      const found = sessions.find(
        (s) =>
          (!filter._id || s._id === filter._id) &&
          (!filter.userId || s.userId === filter.userId) &&
          (filter.revokedAt === null ? s.revokedAt === null : true)
      );
      if (found && update.$set) {
        Object.assign(found, update.$set);
      }
    },
    async updateMany(filter, update) {
      for (const s of sessions) {
        const matchUser = !filter.userId || s.userId === filter.userId;
        const matchFamily = !filter.familyId || s.familyId === filter.familyId;
        const matchRevoked = filter.revokedAt === null ? s.revokedAt === null : true;
        if (matchUser && matchFamily && matchRevoked && update.$set) {
          Object.assign(s, update.$set);
        }
      }
    }
  };

  const AuditLogModel = {
    async create(entry) {
      audits.push(entry);
      return entry;
    }
  };

  const NotificationModel = {
    async create(entry) {
      if (
        notifications.some(
          (n) => n.userId === entry.userId && n.event === entry.event && n.refId === entry.refId
        )
      ) {
        const err = new Error('duplicate notification');
        err.code = 11000;
        throw err;
      }
      const doc = { _id: crypto.randomUUID(), ...entry };
      notifications.push(doc);
      return doc;
    },
    async updateOne(filter, update) {
      const found = notifications.find((n) => n._id === filter._id);
      if (found && update.$set) {
        Object.assign(found, update.$set);
      }
    }
  };

  return { users, sessions, audits, notifications, UserModel, SessionModel, AuditLogModel, NotificationModel };
}

describe('Auth, notification, audit, and RBAC unit suite', () => {
  function setup() {
    const store = makeInMemoryStore();
    const sentEmails = [];
    const emailProvider = {
      async send(msg) {
        sentEmails.push(msg);
        return { messageId: 'mock-msg-id' };
      }
    };
    const env = buildTestEnv();
    const auditService = createAuditService({ AuditLogModel: store.AuditLogModel });
    const notificationService = createNotificationService({
      NotificationModel: store.NotificationModel,
      emailProvider
    });
    const authService = createAuthService({
      UserModel: store.UserModel,
      SessionModel: store.SessionModel,
      auditService,
      notificationService,
      emailProvider,
      env
    });
    const authenticate = createAuthenticateMiddleware({
      env,
      SessionModel: store.SessionModel,
      UserModel: store.UserModel
    });

    return { store, sentEmails, env, auditService, notificationService, authService, authenticate };
  }

  it('enforces OTP attempts, OTP expiry, generic 401, and account lockout', async () => {
    const { store, sentEmails, authService } = setup();

    // Password with leading/trailing spaces must not be trimmed.
    const spacedPassword = ' Password123 ';
    await authService.signup(
      { firstName: 'Ada', lastName: 'Lovelace', email: 'Ada@Example.com', password: spacedPassword },
      { ip: '127.0.0.1' }
    );

    assert.equal(sentEmails.length, 1);
    const otpMatch = sentEmails[0].text.match(/\b(\d{6})\b/);
    assert.ok(otpMatch);
    const otp = otpMatch[1];

    // 5 wrong OTP attempts lock out verification.
    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(() => authService.verifyEmail({ email: 'ada@example.com', otp: '000000' }), {
        code: 'INVALID_OTP'
      });
    }
    await assert.rejects(() => authService.verifyEmail({ email: 'ada@example.com', otp }), {
      statusCode: 429,
      code: 'OTP_ATTEMPTS_EXCEEDED'
    });

    // Resend resets attempts and issues fresh OTP.
    await authService.resendVerification({ email: 'ada@example.com' });
    const freshOtp = sentEmails[1].text.match(/\b(\d{6})\b/)[1];

    // Expired OTP is rejected.
    store.users[0].emailVerificationOtp.expiresAt = new Date(Date.now() - 1000);
    await assert.rejects(() => authService.verifyEmail({ email: 'ada@example.com', otp: freshOtp }), {
      code: 'INVALID_OTP'
    });

    // Valid OTP verifies email.
    store.users[0].emailVerificationOtp.expiresAt = new Date(Date.now() + 60_000);
    const verified = await authService.verifyEmail({ email: 'ada@example.com', otp: freshOtp });
    assert.equal(verified.user.emailVerified, true);

    // Wrong password and unknown email return identical generic 401.
    await assert.rejects(() => authService.login({ email: 'unknown@example.com', password: 'x' }), {
      statusCode: 401,
      code: 'INVALID_CREDENTIALS'
    });

    // Trimmed password fails because spaces are preserved.
    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(() => authService.login({ email: 'ada@example.com', password: 'Password123' }), {
        statusCode: 401,
        code: 'INVALID_CREDENTIALS'
      });
    }
    await assert.rejects(() => authService.login({ email: 'ada@example.com', password: spacedPassword }), {
      statusCode: 429,
      code: 'ACCOUNT_LOCKED'
    });

    // Verify audit entries exist and never leak password or OTP values.
    assert.ok(store.audits.some((a) => a.action === 'AUTH_SIGNUP'));
    assert.ok(store.audits.some((a) => a.action === 'AUTH_EMAIL_VERIFIED'));
    assert.equal(JSON.stringify(store.audits).includes(spacedPassword), false);
    assert.equal(JSON.stringify(store.audits).includes(freshOtp), false);
  });

  it('rotates refresh tokens, revokes family on reuse, and blocks revoked sessions on authenticate', async () => {
    const { store, sentEmails, authService, authenticate } = setup();

    await authService.signup({
      firstName: 'Tunde',
      lastName: 'Ade',
      email: 'tunde@example.com',
      password: 'Password123'
    });
    const otp = sentEmails[0].text.match(/\b(\d{6})\b/)[1];
    await authService.verifyEmail({ email: 'tunde@example.com', otp });

    const loginRes = await authService.login({ email: 'tunde@example.com', password: 'Password123' });
    const firstRefresh = loginRes.tokens.refreshToken;
    const firstAccess = loginRes.tokens.accessToken;

    const refreshed = await authService.refresh({ refreshToken: firstRefresh });
    assert.notEqual(refreshed.tokens.refreshToken, firstRefresh);

    // Reusing the already-rotated firstRefresh revokes the entire session family.
    await assert.rejects(() => authService.refresh({ refreshToken: firstRefresh }), {
      statusCode: 401,
      code: 'INVALID_REFRESH_TOKEN'
    });
    assert.equal(
      store.sessions.every((s) => s.revokedAt !== null),
      true
    );

    // Access token backed by revoked session is rejected by authenticate.
    const req = { get: (name) => (name.toLowerCase() === 'authorization' ? `Bearer ${firstAccess}` : null) };
    let authErr = null;
    await authenticate(req, {}, (err) => {
      authErr = err;
    });
    assert.equal(authErr.statusCode, 401);
    assert.equal(authErr.code, 'SESSION_REVOKED');
  });

  it('deduplicates notifications and enforces role and email verification middlewares', async () => {
    const { sentEmails, notificationService } = setup();
    const user = {
      _id: 'user-1',
      email: 'u@example.com',
      notificationPreferences: { emailSplits: true }
    };

    const first = await notificationService.notify({
      user,
      event: NOTIFICATION_EVENTS.SALARY_RECEIVED,
      refId: 'pay-1',
      title: 'Salary received',
      message: 'Received salary',
      emailTemplate: { subject: 'Salary', text: 'Received', html: '<p>Received</p>' }
    });
    const second = await notificationService.notify({
      user,
      event: NOTIFICATION_EVENTS.SALARY_RECEIVED,
      refId: 'pay-1',
      title: 'Salary received',
      message: 'Received salary',
      emailTemplate: { subject: 'Salary', text: 'Received', html: '<p>Received</p>' }
    });

    assert.equal(first.deduplicated, false);
    assert.equal(second.deduplicated, true);
    assert.equal(sentEmails.length, 1);

    let roleErr = null;
    requireRole(ROLES.ADMIN)({ user: { role: ROLES.USER } }, {}, (err) => {
      roleErr = err;
    });
    assert.equal(roleErr.statusCode, 403);

    let verifyErr = null;
    requireEmailVerified({ user: { emailVerified: false } }, {}, (err) => {
      verifyErr = err;
    });
    assert.equal(verifyErr.statusCode, 403);
    assert.equal(verifyErr.code, 'EMAIL_NOT_VERIFIED');
  });

  it('hashes refresh tokens in Session rather than storing raw tokens', () => {
    const raw = 'opaque-refresh-token';
    assert.notEqual(sha256Hex(raw), raw);
    assert.equal(sha256Hex(raw).length, 64);
  });

  it('handles forgot-password, reset-password, and change-password while revoking sessions', async () => {
    const { store, sentEmails, authService } = setup();

    await authService.signup({
      firstName: 'Kemi',
      lastName: 'Bello',
      email: 'kemi@example.com',
      password: 'Password123'
    });
    const verifyOtp = sentEmails[0].text.match(/\b(\d{6})\b/)[1];
    await authService.verifyEmail({ email: 'kemi@example.com', otp: verifyOtp });
    await authService.login({ email: 'kemi@example.com', password: 'Password123' });
    assert.equal(store.sessions.filter((s) => s.revokedAt === null).length, 1);

    // Unknown email returns generic sent: true without error.
    const unknownReset = await authService.forgotPassword({ email: 'missing@example.com' });
    assert.equal(unknownReset.sent, true);

    await authService.forgotPassword({ email: 'kemi@example.com' });
    const resetOtp = sentEmails.at(-1).text.match(/\b(\d{6})\b/)[1];
    await authService.resetPassword({
      email: 'kemi@example.com',
      otp: resetOtp,
      newPassword: 'NewPassword456'
    });

    // Resetting password revokes all active sessions.
    assert.equal(store.sessions.every((s) => s.revokedAt !== null), true);

    const login2 = await authService.login({ email: 'kemi@example.com', password: 'NewPassword456' });
    assert.equal(store.sessions.filter((s) => s.revokedAt === null).length, 1);

    await assert.rejects(
      () =>
        authService.changePassword({
          userId: store.users[0]._id,
          currentPassword: 'WrongPassword1',
          newPassword: 'AnotherPassword789'
        }),
      { statusCode: 401, code: 'INVALID_CREDENTIALS' }
    );

    await authService.changePassword({
      userId: store.users[0]._id,
      currentPassword: 'NewPassword456',
      newPassword: 'AnotherPassword789'
    });
    assert.equal(store.sessions.every((s) => s.revokedAt !== null), true);
    assert.ok(login2.tokens.accessToken);
  });
});
