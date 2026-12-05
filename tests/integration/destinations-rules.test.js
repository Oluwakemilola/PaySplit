import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { KYC_STATUSES } from '../../config/constants.js';
import { SplitRule } from '../../models/SplitRule.js';
import { User } from '../../models/User.js';
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from '../helpers/db.js';
import { startTestServer } from '../helpers/testApp.js';

describe('Integration: Wallets, Beneficiaries, SplitRules, 409 uniqueness, and cross-user 404', () => {
  let serverCtx;
  const sentEmails = [];

  before(async () => {
    await connectTestDatabase();
    serverCtx = await startTestServer({
      providers: {
        emailProvider: {
          async send(msg) {
            sentEmails.push(msg);
            return { messageId: `msg-${sentEmails.length}` };
          }
        },
        paymentProvider: {
          name: 'PAYSTACK',
          async listBanks() {
            return [{ name: 'GTBank', code: '058', slug: 'guaranty-trust-bank', type: 'nuban', currency: 'NGN' }];
          },
          async resolveAccount({ accountNumber, bankCode }) {
            return { accountNumber, accountName: 'MAMA ADA', bankCode };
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

  async function signupVerifyAndLogin(email, kycApproved = true) {
    await fetch(`${serverCtx.baseUrl}/api/v1/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        firstName: 'Test',
        lastName: 'User',
        email,
        password: 'Password123',
        confirmPassword: 'Password123'
      })
    });
    const otp = sentEmails.at(-1).text.match(/\b(\d{6})\b/)[1];
    await fetch(`${serverCtx.baseUrl}/api/v1/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, otp })
    });
    if (kycApproved) {
      await User.updateOne({ email }, { $set: { kycStatus: KYC_STATUSES.APPROVED } });
    }
    const loginRes = await fetch(`${serverCtx.baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'Password123' })
    });
    return (await loginRes.json()).data.tokens.accessToken;
  }

  it('enforces one-rule-per-destination 409, cross-user 404 on every route, and soft-delete history', async () => {
    const tokenA = await signupVerifyAndLogin('usera@example.com', true);
    const tokenB = await signupVerifyAndLogin('userb@example.com', false);

    // User A creates wallet and beneficiary.
    const walletRes = await fetch(`${serverCtx.baseUrl}/api/v1/wallets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ name: 'Savings', category: 'SAVINGS', targetAmount: 20_000_000 })
    });
    assert.equal(walletRes.status, 201);
    const walletId = (await walletRes.json()).data.id;

    const benRes = await fetch(`${serverCtx.baseUrl}/api/v1/beneficiaries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        name: 'Mother',
        category: 'FAMILY',
        bankCode: '058',
        bankName: 'GTBank',
        accountNumber: '0123456789'
      })
    });
    assert.equal(benRes.status, 201);
    const beneficiaryId = (await benRes.json()).data.id;

    // Create first rule for wallet.
    const ruleRes = await fetch(`${serverCtx.baseUrl}/api/v1/split-rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        name: 'Save 200k',
        destinationType: 'WALLET',
        destinationId: walletId,
        allocationType: 'FIXED',
        value: 20_000_000,
        priority: 1
      })
    });
    assert.equal(ruleRes.status, 201);
    const ruleId = (await ruleRes.json()).data.rule.id;

    // Second rule for the same wallet hits partial unique index -> 409 with existingRuleId.
    const dupRes = await fetch(`${serverCtx.baseUrl}/api/v1/split-rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        name: 'Duplicate',
        destinationType: 'WALLET',
        destinationId: walletId,
        allocationType: 'FIXED',
        value: 1_000_000,
        priority: 2
      })
    });
    assert.equal(dupRes.status, 409);
    const dupBody = await dupRes.json();
    assert.equal(dupBody.error.code, 'RULE_ALREADY_EXISTS');
    assert.equal(dupBody.error.details.existingRuleId, ruleId);

    // Cross-user access returns 404 across wallets, beneficiaries, and split-rules.
    const crossChecks = [
      ['GET', `/api/v1/wallets/${walletId}`],
      ['PATCH', `/api/v1/wallets/${walletId}`, { name: 'Hacked' }],
      ['DELETE', `/api/v1/wallets/${walletId}`],
      ['GET', `/api/v1/beneficiaries/${beneficiaryId}`],
      ['PATCH', `/api/v1/beneficiaries/${beneficiaryId}`, { name: 'Hacked' }],
      ['DELETE', `/api/v1/beneficiaries/${beneficiaryId}`],
      ['GET', `/api/v1/split-rules/${ruleId}`],
      ['PATCH', `/api/v1/split-rules/${ruleId}`, { name: 'Hacked' }],
      ['POST', `/api/v1/split-rules/${ruleId}/pause`],
      ['DELETE', `/api/v1/split-rules/${ruleId}`]
    ];
    for (const [method, path, body] of crossChecks) {
      const res = await fetch(`${serverCtx.baseUrl}${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenB}`
        },
        body: body ? JSON.stringify(body) : undefined
      });
      assert.equal(res.status, 404, `Expected 404 for ${method} ${path}`);
    }

    // Deleting rule keeps record in DB with deletedAt set.
    const delRes = await fetch(`${serverCtx.baseUrl}/api/v1/split-rules/${ruleId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tokenA}` }
    });
    assert.equal(delRes.status, 200);
    const dbRule = await SplitRule.findById(ruleId).lean();
    assert.ok(dbRule.deletedAt);
  });
});
