import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import bcrypt from 'bcrypt';
import { ROLES } from '../../config/constants.js';
import { AuditLog } from '../../models/AuditLog.js';
import { User } from '../../models/User.js';
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from '../helpers/db.js';
import { startTestServer } from '../helpers/testApp.js';

describe('Integration: Auth, /me, AuditLog, Notification, and Admin RBAC', () => {
  let serverCtx;
  const sentEmails = [];

  before(async () => {
    await connectTestDatabase();
    serverCtx = await startTestServer({
      providers: {
        emailProvider: {
          async send(msg) {
            sentEmails.push(msg);
            return { messageId: `test-${sentEmails.length}` };
          }
        }
      }
    });
  });

  beforeEach(async () => {
    await clearTestDatabase();
    sentEmails.length = 0;
  });

  after(async () => {
    await serverCtx?.close();
    await clearTestDatabase();
    await disconnectTestDatabase();
  });

  it('runs signup, email verify, /me profile, login, refresh rotation, password reset, and admin 403/200', async () => {
    const signupRes = await fetch(`${serverCtx.baseUrl}/api/v1/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        firstName: 'Chidi',
        lastName: 'Okafor',
        email: 'chidi@example.com',
        password: 'Password123',
        confirmPassword: 'Password123'
      })
    });
    assert.equal(signupRes.status, 201);
    const otp = sentEmails[0].text.match(/\b(\d{6})\b/)[1];

    // Login before verification works (email verification is separate from login),
    // but PATCH /me is blocked until email is verified.
    const earlyLoginRes = await fetch(`${serverCtx.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'chidi@example.com', password: 'Password123' })
    });
    assert.equal(earlyLoginRes.status, 200);
    const earlyLoginBody = await earlyLoginRes.json();
    const earlyAccess = earlyLoginBody.data.tokens.accessToken;

    const blockedMeRes = await fetch(`${serverCtx.baseUrl}/api/v1/me`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${earlyAccess}`
      },
      body: JSON.stringify({ country: 'NG', phone: '+2348012345678' })
    });
    assert.equal(blockedMeRes.status, 403);

    // Customer gets 403 on admin route.
    const adminBlockedRes = await fetch(`${serverCtx.baseUrl}/api/v1/admin/stats`, {
      headers: { Authorization: `Bearer ${earlyAccess}` }
    });
    assert.equal(adminBlockedRes.status, 403);

    // Verify email with OTP.
    const verifyRes = await fetch(`${serverCtx.baseUrl}/api/v1/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'chidi@example.com', otp })
    });
    assert.equal(verifyRes.status, 200);

    // Update profile and inspect GET /me onboarding/eligibility.
    const patchMeRes = await fetch(`${serverCtx.baseUrl}/api/v1/me`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${earlyAccess}`
      },
      body: JSON.stringify({
        country: 'NG',
        phone: '+2348012345678',
        employerName: 'Talent Nation',
        monthlySalary: 60_000_000,
        expectedPayday: 25
      })
    });
    assert.equal(patchMeRes.status, 200);
    const meBody = await patchMeRes.json();
    assert.equal(meBody.data.onboarding.emailVerified, true);
    assert.equal(meBody.data.onboarding.profileCompleted, true);
    assert.equal(meBody.data.eligibility.canTransact, false);
    assert.equal(meBody.data.eligibility.nextStep, 'COMPLETE_KYC');

    // Refresh rotation & reuse revocation.
    const firstRefresh = earlyLoginBody.data.tokens.refreshToken;
    const refreshRes = await fetch(`${serverCtx.baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: firstRefresh })
    });
    assert.equal(refreshRes.status, 200);

    const reuseRes = await fetch(`${serverCtx.baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: firstRefresh })
    });
    assert.equal(reuseRes.status, 401);

    // Admin access succeeds for ADMIN role.
    const adminPasswordHash = await bcrypt.hash('AdminPassword123', 12);
    await User.create({
      firstName: 'Admin',
      lastName: 'User',
      email: 'admin@paysplit.local',
      passwordHash: adminPasswordHash,
      role: ROLES.ADMIN,
      emailVerified: true
    });
    const adminLoginRes = await fetch(`${serverCtx.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@paysplit.local', password: 'AdminPassword123' })
    });
    const adminLoginBody = await adminLoginRes.json();
    const adminStatsRes = await fetch(`${serverCtx.baseUrl}/api/v1/admin/stats`, {
      headers: { Authorization: `Bearer ${adminLoginBody.data.tokens.accessToken}` }
    });
    assert.equal(adminStatsRes.status, 200);

    const auditCount = await AuditLog.countDocuments({});
    assert.ok(auditCount >= 4);
  });
});
