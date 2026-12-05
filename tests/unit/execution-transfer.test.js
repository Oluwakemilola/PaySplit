import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  EXECUTION_ITEM_STATUSES,
  SPLIT_EXECUTION_STATUSES,
  TRANSFER_STATUSES
} from '../../config/constants.js';
import { createIdempotencyMiddleware } from '../../middlewares/idempotency.js';
import { createWebhookSignatureMiddleware } from '../../middlewares/webhookSignature.js';
import { createPaystackAdapter } from '../../providers/payment/paystack.adapter.js';
import { computeExecutionStatus, createTransferService } from '../../services/transfer.js';
import { encryptSensitive } from '../../utils/crypto.js';
import { buildTestEnv } from '../helpers/testApp.js';

describe('Phase 6: Paystack transfer/webhook adapter, idempotency, verify-before-send, and dependencies', () => {
  it('Paystack adapter handles createRecipient, initiateTransfer statuses/timeouts, verifyTransfer, and parseWebhook', async () => {
    const env = buildTestEnv();
    let mode = 'success';
    const mockFetch = async (url) => {
      if (url.endsWith('/transferrecipient')) {
        return new Response(JSON.stringify({ status: true, data: { recipient_code: 'RCP_123' } }), {
          status: 200
        });
      }
      if (url.endsWith('/transfer')) {
        if (mode === 'timeout') throw new Error('network timeout');
        if (mode === '500') return new Response(JSON.stringify({ message: 'down' }), { status: 500 });
        if (mode === '400') {
          return new Response(JSON.stringify({ status: false, message: 'invalid recipient' }), {
            status: 400
          });
        }
        return new Response(
          JSON.stringify({ status: true, data: { status: mode, transfer_code: 'TRF_1' } }),
          { status: 200 }
        );
      }
      if (url.includes('/transfer/verify/')) {
        if (mode === '404') return new Response('{}', { status: 404 });
        if (mode === '500') return new Response('{}', { status: 500 });
        return new Response(
          JSON.stringify({
            status: true,
            data: { status: 'success', transfer_code: 'TRF_1', amount: 500_000 }
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    };

    const paystack = createPaystackAdapter(env, mockFetch);
    const rec = await paystack.createRecipient({
      name: 'Ada',
      accountNumber: '0001234567',
      bankCode: '058'
    });
    assert.equal(rec.recipientCode, 'RCP_123');

    mode = 'success';
    assert.equal((await paystack.initiateTransfer({ amount: 1000, recipientCode: 'RCP_123', reference: 'ref-1' })).status, TRANSFER_STATUSES.SUCCESS);
    mode = 'pending';
    assert.equal((await paystack.initiateTransfer({ amount: 1000, recipientCode: 'RCP_123', reference: 'ref-1' })).status, TRANSFER_STATUSES.PROCESSING);
    mode = '400';
    assert.equal((await paystack.initiateTransfer({ amount: 1000, recipientCode: 'RCP_123', reference: 'ref-1' })).status, TRANSFER_STATUSES.FAILED);
    mode = '500';
    assert.equal((await paystack.initiateTransfer({ amount: 1000, recipientCode: 'RCP_123', reference: 'ref-1' })).status, TRANSFER_STATUSES.UNCERTAIN);
    mode = 'timeout';
    assert.equal((await paystack.initiateTransfer({ amount: 1000, recipientCode: 'RCP_123', reference: 'ref-1' })).status, TRANSFER_STATUSES.UNCERTAIN);

    mode = '404';
    assert.deepEqual(await paystack.verifyTransfer('ref-1'), { found: false, uncertain: false });
    mode = '500';
    assert.deepEqual(await paystack.verifyTransfer('ref-1'), { found: false, uncertain: true });
    mode = 'success';
    assert.equal((await paystack.verifyTransfer('ref-1')).found, true);

    const parsedPayIn = paystack.parseWebhook({
      event: 'charge.success',
      data: {
        id: 999,
        reference: 'PSK_123',
        amount: 60_000_000,
        currency: 'NGN',
        authorization: { receiver_bank_account_number: '9912345678' }
      }
    });
    assert.equal(parsedPayIn.kind, 'PAY_IN');
    assert.equal(parsedPayIn.amount, 60_000_000);

    const parsedTransfer = paystack.parseWebhook({
      event: 'transfer.reversed',
      data: { id: 888, reference: 'item1-a1', transfer_code: 'TRF_1', amount: 500_000 }
    });
    assert.equal(parsedTransfer.kind, 'TRANSFER');
    assert.equal(parsedTransfer.status, TRANSFER_STATUSES.REVERSED);
  });

  it('webhookSignature middleware verifies raw bytes and rejects bad signatures', () => {
    const secret = 'sk_test_secret';
    const verifySignature = (raw, headers) => {
      const expected = crypto.createHmac('sha512', secret).update(raw).digest('hex');
      return headers['x-paystack-signature'] === expected;
    };
    const mw = createWebhookSignatureMiddleware({ verifySignature, providerName: 'Paystack' });

    const rawBody = Buffer.from('{"event":"charge.success"}');
    const goodSig = crypto.createHmac('sha512', secret).update(rawBody).digest('hex');

    let passed = false;
    mw({ rawBody, headers: { 'x-paystack-signature': goodSig } }, {}, (err) => {
      assert.equal(err, undefined);
      passed = true;
    });
    assert.equal(passed, true);

    let rejectedErr = null;
    mw({ rawBody, headers: { 'x-paystack-signature': 'wrong' } }, {}, (err) => {
      rejectedErr = err;
    });
    assert.equal(rejectedErr.statusCode, 401);
    assert.equal(rejectedErr.code, 'INVALID_WEBHOOK_SIGNATURE');
  });

  it('idempotency middleware enforces header, replays identical requests, and returns 409 on payload mismatch', async () => {
    const stored = [];
    const IdempotencyKeyModel = {
      findOne(filter) {
        const found = stored.find(
          (row) => row.userId === filter.userId && row.key === filter.key && row.route === filter.route
        );
        return { lean: async () => found || null };
      },
      async create(doc) {
        stored.push(doc);
        return doc;
      }
    };

    const mw = createIdempotencyMiddleware({ IdempotencyKeyModel });

    // Missing header -> 400.
    let missingErr = null;
    await mw({ get: () => null, user: { id: 'u1' } }, {}, (err) => {
      missingErr = err;
    });
    assert.equal(missingErr.statusCode, 400);
    assert.equal(missingErr.code, 'IDEMPOTENCY_KEY_REQUIRED');

    // First call records response on finish.
    const listeners = {};
    const res1 = {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        this.sent = body;
        return this;
      },
      on(ev, fn) {
        listeners[ev] = fn;
      }
    };
    await mw(
      {
        get: (h) => (h.toLowerCase() === 'idempotency-key' ? 'key-1' : null),
        user: { id: 'u1' },
        method: 'POST',
        baseUrl: '/api/v1/splits',
        path: '/run-now',
        params: {},
        body: { a: 1 }
      },
      res1,
      () => {
        res1.status(200).json({ success: true, data: { run: 1 } });
      }
    );
    listeners.finish();
    assert.equal(stored.length, 1);

    // Identical replay returns stored body immediately without calling next.
    const res2 = {
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        this.sent = body;
        return this;
      }
    };
    let nextCalled = false;
    await mw(
      {
        get: (h) => (h.toLowerCase() === 'idempotency-key' ? 'key-1' : null),
        user: { id: 'u1' },
        method: 'POST',
        baseUrl: '/api/v1/splits',
        path: '/run-now',
        params: {},
        body: { a: 1 }
      },
      res2,
      () => {
        nextCalled = true;
      }
    );
    assert.equal(nextCalled, false);
    assert.deepEqual(res2.sent, { success: true, data: { run: 1 } });

    // Different payload with same key -> 409.
    let mismatchErr = null;
    await mw(
      {
        get: (h) => (h.toLowerCase() === 'idempotency-key' ? 'key-1' : null),
        user: { id: 'u1' },
        method: 'POST',
        baseUrl: '/api/v1/splits',
        path: '/run-now',
        params: {},
        body: { a: 2 }
      },
      {},
      (err) => {
        mismatchErr = err;
      }
    );
    assert.equal(mismatchErr.statusCode, 409);
    assert.equal(mismatchErr.code, 'IDEMPOTENCY_KEY_REUSED');
  });

  it('computes derived execution status accurately across all item combinations', () => {
    assert.equal(
      computeExecutionStatus([
        { status: EXECUTION_ITEM_STATUSES.SUCCESS },
        { status: EXECUTION_ITEM_STATUSES.PENDING }
      ]),
      SPLIT_EXECUTION_STATUSES.PENDING
    );
    assert.equal(
      computeExecutionStatus([{ status: EXECUTION_ITEM_STATUSES.SUCCESS }]),
      SPLIT_EXECUTION_STATUSES.SUCCESSFUL
    );
    assert.equal(
      computeExecutionStatus([
        { status: EXECUTION_ITEM_STATUSES.SUCCESS },
        { status: EXECUTION_ITEM_STATUSES.SKIPPED }
      ]),
      SPLIT_EXECUTION_STATUSES.PARTIALLY_COMPLETED
    );
    assert.equal(
      computeExecutionStatus([{ status: EXECUTION_ITEM_STATUSES.FAILED }]),
      SPLIT_EXECUTION_STATUSES.FAILED
    );
  });

  it('dispatchTransfer verifies with provider before initiating so existing transfers are never duplicated', async () => {
    const env = buildTestEnv();
    let initiateCalls = 0;
    let verifyCalls = 0;

    const transferDoc = {
      _id: 'tr-1',
      userId: 'u1',
      beneficiaryId: 'b1',
      salaryPaymentId: 'sp-1',
      executionId: 'ex-1',
      executionItemId: 'it-1',
      reference: 'it1-a1',
      amount: 500_000,
      status: TRANSFER_STATUSES.PENDING,
      toObject() {
        return { ...this };
      }
    };

    const TransferModel = {
      findById() {
        return {
          ...transferDoc,
          lean: async () => ({ ...transferDoc }),
          then: (resolve, reject) => Promise.resolve(transferDoc).then(resolve, reject)
        };
      },
      async findOneAndUpdate() {
        return transferDoc;
      },
      async updateOne(_f, update) {
        Object.assign(transferDoc, update.$set);
      }
    };

    const BeneficiaryModel = {
      findById() {
        return {
          select: async () => ({
            _id: 'b1',
            name: 'Mum',
            bankCode: '058',
            currency: 'NGN',
            accountNumberEncrypted: encryptSensitive('0001234567', env.ENCRYPTION_KEY),
            providerRecipientCode: 'RCP_1'
          })
        };
      }
    };

    const transferService = createTransferService({
      TransferModel,
      BeneficiaryModel,
      env,
      paymentProvider: {
        async verifyTransfer() {
          verifyCalls += 1;
          return { found: true, uncertain: false, status: TRANSFER_STATUSES.PROCESSING, transferCode: 'TRF_EXISTING' };
        },
        async initiateTransfer() {
          initiateCalls += 1;
          return { status: TRANSFER_STATUSES.SUCCESS };
        }
      }
    });

    await transferService.dispatchTransfer('tr-1');
    assert.equal(verifyCalls, 1);
    assert.equal(initiateCalls, 0);
    assert.equal(transferDoc.status, TRANSFER_STATUSES.PROCESSING);
  });

  it('enforces port isolation: execution, transfer, and webhook services do not import paystack.adapter.js', () => {
    for (const file of ['services/execution.js', 'services/transfer.js', 'services/paystackWebhook.js']) {
      const source = fs.readFileSync(path.resolve(process.cwd(), file), 'utf8');
      assert.equal(source.includes('paystack.adapter'), false, `${file} must not import adapter directly`);
    }
  });
});
