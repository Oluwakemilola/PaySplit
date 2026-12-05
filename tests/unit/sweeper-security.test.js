import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import pino from 'pino';
import {
  KYC_STATUSES,
  LEDGER_ACCOUNT_TYPES,
  ROLES,
  SALARY_PAYMENT_STATUSES,
  TRANSFER_STATUSES
} from '../../config/constants.js';
import { createSweeperJob } from '../../jobs/sweeper.js';
import { REDACT_PATHS } from '../../utils/logger.js';
import { startTestServer } from '../helpers/testApp.js';

describe('Phase 9: Sweeper lock, reconciliation detection, reminders, and security hardening', () => {
  it('enforces overlap-safe lock and detects all four reconciliation mismatches', async () => {
    let lock = null;
    const issues = [];

    const JobLockModel = {
      async findOneAndUpdate(filter, update) {
        if (lock && lock.name === filter.name && lock.lockedUntil <= filter.lockedUntil.$lte) {
          lock = { ...lock, ...update.$set };
          return lock;
        }
        return null;
      },
      async create(doc) {
        if (lock && lock.name === doc.name) {
          const err = new Error('dup lock');
          err.code = 11000;
          throw err;
        }
        lock = { ...doc };
        return lock;
      },
      async updateOne(filter, update) {
        if (lock && lock.name === filter.name && lock.ownerId === filter.ownerId) {
          Object.assign(lock, update.$set);
        }
      }
    };

    const ReconciliationIssueModel = {
      async findOneAndUpdate(filter, update) {
        const existing = issues.find(
          (i) => i.type === filter.type && i.entityId === filter.entityId && i.status === filter.status
        );
        if (existing) return existing;
        const created = { _id: crypto.randomUUID(), ...update.$setOnInsert };
        issues.push(created);
        return created;
      }
    };

    const emptyQuery = (rows = []) => ({
      sort() { return this; },
      limit() { return this; },
      select() { return this; },
      lean: async () => rows,
      then: (resolve, reject) => Promise.resolve(rows).then(resolve, reject)
    });

    const sweeper = createSweeperJob({
      JobLockModel,
      WebhookEventModel: { find: () => emptyQuery([]) },
      SalaryPaymentModel: {
        find: (filter) =>
          emptyQuery(
            filter.status === SALARY_PAYMENT_STATUSES.PROCESSED
              ? [{ _id: 'sp-corrupt', userId: 'u1', amount: 50_000 }]
              : []
          )
      },
      SplitExecutionModel: {
        findOne: () => ({
          lean: async () => ({
            _id: 'ex-corrupt',
            salaryAmount: 50_000,
            totalAllocated: 40_000,
            remainder: 5_000
          })
        })
      },
      SplitRuleModel: { countDocuments: async () => 0 },
      TransferModel: {
        find: (filter) =>
          emptyQuery(
            filter.status === TRANSFER_STATUSES.SUCCESS
              ? [{ _id: 'tr-nosettle', userId: 'u1', reference: 'ref-nosettle', amount: 10_000, status: 'SUCCESS' }]
              : []
          )
      },
      LedgerAccountModel: {
        find: () =>
          emptyQuery([{ _id: 'acc-neg', ownerId: 'u1', type: LEDGER_ACCOUNT_TYPES.USER_WALLET }])
      },
      JournalModel: {
        findOne: () => ({ lean: async () => null }),
        find: () => emptyQuery([])
      },
      ReconciliationIssueModel,
      UserModel: { find: () => emptyQuery([]) },
      ledgerService: {
        async getGlobalTrialBalance() {
          return { totalDebits: 1000, totalCredits: 900, balanced: false };
        },
        async summarizeAccount() {
          return { credits: 0, debits: 500, balance: -500 };
        }
      },
      executionService: { executeSalaryPayment: async () => ({}) },
      transferService: { dispatchTransfer: async () => ({}) },
      paystackWebhookService: { processEventRecord: async () => ({}) },
      paymentProvider: {
        async verifyTransfer() {
          return { found: false, uncertain: false };
        }
      }
    });

    // Simulate active lock held by another worker -> skipped.
    lock = {
      name: 'paysplit-sweeper',
      ownerId: 'other-worker',
      acquiredAt: new Date(),
      lockedUntil: new Date(Date.now() + 60_000)
    };
    const skippedRes = await sweeper.runSweep();
    assert.equal(skippedRes.acquired, false);
    assert.equal(skippedRes.skipped, true);

    // Expire lock -> sweep runs and detects all 4 issue classes (+ provider mismatch).
    lock.lockedUntil = new Date(Date.now() - 1000);
    const res = await sweeper.runSweep({ verifyProviderOnReconcile: true });
    assert.equal(res.acquired, true);
    assert.ok(res.reconciliationIssues >= 4);

    const types = new Set(issues.map((i) => i.type));
    assert.ok(types.has('GLOBAL_TRIAL_BALANCE_MISMATCH'));
    assert.ok(types.has('NEGATIVE_USER_BALANCE'));
    assert.ok(types.has('MISSING_SETTLE_JOURNAL'));
    assert.ok(types.has('PROVIDER_TRANSFER_MISMATCH'));
    assert.ok(types.has('PAYMENT_ALLOCATION_MISMATCH'));
  });

  it('sends upcoming split reminder and monthly summary once via deduplicated Notification keys', async () => {
    const notified = [];
    const seenKeys = new Set();

    const emptyQuery = (rows = []) => ({
      sort() { return this; },
      limit() { return this; },
      select() { return this; },
      lean: async () => rows,
      then: (resolve, reject) => Promise.resolve(rows).then(resolve, reject)
    });

    const sweeper = createSweeperJob({
      JobLockModel: {
        findOneAndUpdate: async () => null,
        create: async () => ({}),
        updateOne: async () => ({})
      },
      WebhookEventModel: { find: () => emptyQuery([]) },
      SalaryPaymentModel: { find: () => emptyQuery([]) },
      SplitExecutionModel: { findOne: () => ({ lean: async () => null }) },
      SplitRuleModel: { countDocuments: async () => 1 },
      TransferModel: { find: () => emptyQuery([]) },
      LedgerAccountModel: { find: () => emptyQuery([]) },
      JournalModel: {
        findOne: () => ({ lean: async () => null }),
        find: () => emptyQuery([{ type: 'PAY_IN', amount: 50_000_000 }])
      },
      ReconciliationIssueModel: { findOneAndUpdate: async () => ({}) },
      UserModel: {
        find: () =>
          emptyQuery([
            {
              _id: 'u1',
              firstName: 'Ada',
              email: 'ada@example.com',
              role: ROLES.USER,
              emailVerified: true,
              kycStatus: KYC_STATUSES.APPROVED,
              expectedPayday: 3
            }
          ])
      },
      ledgerService: {
        async getGlobalTrialBalance() {
          return { totalDebits: 0, totalCredits: 0, balanced: true };
        },
        async getUserAccountBalances() {
          return { collectionBalance: 10_000_000 };
        }
      },
      notificationService: {
        async notify({ user, event, refId }) {
          const key = `${user._id}:${event}:${refId}`;
          if (seenKeys.has(key)) return { deduplicated: true };
          seenKeys.add(key);
          notified.push(event);
          return { deduplicated: false };
        }
      },
      paymentProvider: { verifyTransfer: async () => ({ found: false }) }
    });

    // Day 2 of month is 1 day before expectedPayday=3 and within day 1..3 for monthly summary.
    const now = new Date('2026-04-02T10:00:00Z');
    const first = await sweeper.runSweep({ now });
    const second = await sweeper.runSweep({ now });
    assert.equal(first.remindersSent, 1);
    assert.equal(first.summariesSent, 1);
    assert.equal(second.remindersSent, 0);
    assert.equal(second.summariesSent, 0);
  });

  it('verifies security headers, jobs secret guard, log redaction, and sweeper port isolation', async () => {
    const sweeperSource = fs.readFileSync(path.resolve(process.cwd(), 'jobs/sweeper.js'), 'utf8');
    assert.equal(sweeperSource.includes('paystack.adapter'), false);
    assert.equal(sweeperSource.includes('qoreid.adapter'), false);

    // Log redaction covers x-jobs-secret and provider secrets.
    const chunks = [];
    const stream = new PassThrough();
    stream.on('data', (c) => chunks.push(c.toString('utf8')));
    const testLog = pino({ redact: { paths: REDACT_PATHS, censor: '[REDACTED]' } }, stream);
    testLog.info({
      req: {
        headers: {
          'x-jobs-secret': 'super-secret-job-key',
          'x-verifyme-signature': 'verifyme-sig-secret',
          authorization: 'Bearer tok'
        }
      },
      PAYSTACK_SECRET_KEY: 'sk_test_12345',
      QOREID_SECRET: 'qid_secret_12345'
    });
    const out = chunks.join('');
    assert.equal(out.includes('super-secret-job-key'), false);
    assert.equal(out.includes('verifyme-sig-secret'), false);
    assert.equal(out.includes('sk_test_12345'), false);
    assert.equal(out.includes('qid_secret_12345'), false);

    const serverCtx = await startTestServer();
    try {
      const healthRes = await fetch(`${serverCtx.baseUrl}/health`);
      assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(healthRes.headers.get('x-powered-by'), null);

      const unauthSweep = await fetch(`${serverCtx.baseUrl}/api/v1/internal/jobs/sweep`, {
        method: 'POST',
        headers: { 'x-jobs-secret': 'wrong-secret' }
      });
      assert.equal(unauthSweep.status, 401);

      const protectedRoutes = [
        ['GET', '/api/v1/me'],
        ['GET', '/api/v1/wallets'],
        ['GET', '/api/v1/beneficiaries'],
        ['GET', '/api/v1/split-rules'],
        ['GET', '/api/v1/splits'],
        ['GET', '/api/v1/transactions'],
        ['GET', '/api/v1/dashboard'],
        ['GET', '/api/v1/notifications'],
        ['GET', '/api/v1/admin/stats'],
        ['GET', '/api/v1/admin/reconciliation']
      ];
      for (const [method, route] of protectedRoutes) {
        const res = await fetch(`${serverCtx.baseUrl}${route}`, { method });
        assert.equal(res.status, 401, `Expected 401 on unauthenticated ${method} ${route}`);
      }
    } finally {
      await serverCtx.close();
    }
  });
});
