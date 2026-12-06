import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { after, before, describe, it } from 'node:test';
import pino from 'pino';
import { z } from 'zod';
import { createRateLimiter } from '../../middlewares/rateLimit.js';
import { validate } from '../../middlewares/validate.js';
import { REDACT_PATHS } from '../../utils/logger.js';
import { startTestServer } from '../helpers/testApp.js';

describe('Foundation HTTP app & middlewares', () => {
  let serverCtx;
  let dbReady = true;

  before(async () => {
    serverCtx = await startTestServer({
      checkDatabaseReady: () => dbReady
    });
    // Mount a temporary validation test route on a dedicated sub-app? Instead test validate middleware directly too.
  });

  after(async () => {
    await serverCtx.close();
  });

  it('serves GET /health with request correlation ID', async () => {
    const res = await fetch(`${serverCtx.baseUrl}/health`);
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('x-request-id'));
    const body = await res.json();
    assert.equal(body.success, true);
    assert.equal(body.data.status, 'ok');
  });

  it('serves GET /ready 200 when connected and 503 when disconnected', async () => {
    dbReady = true;
    const okRes = await fetch(`${serverCtx.baseUrl}/ready`);
    assert.equal(okRes.status, 200);
    const okBody = await okRes.json();
    assert.equal(okBody.data.database, 'connected');

    dbReady = false;
    const failRes = await fetch(`${serverCtx.baseUrl}/ready`);
    assert.equal(failRes.status, 503);
    const failBody = await failRes.json();
    assert.equal(failBody.success, false);
    assert.equal(failBody.error.code, 'NOT_READY');
    dbReady = true;
  });

  it('serves Swagger UI at /docs/', async () => {
    const res = await fetch(`${serverCtx.baseUrl}/docs/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Swagger UI/i);
  });

  it('returns standard 404 error envelope for unknown routes', async () => {
    const res = await fetch(`${serverCtx.baseUrl}/api/v1/does-not-exist`);
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.success, false);
    assert.equal(body.error.code, 'ROUTE_NOT_FOUND');
  });

  it('blocks disallowed CORS origins with 403 and allows same-origin Swagger UI requests', async () => {
    const blockedRes = await fetch(`${serverCtx.baseUrl}/health`, {
      headers: { Origin: 'https://evil.example.com' }
    });
    assert.equal(blockedRes.status, 403);
    const body = await blockedRes.json();
    assert.equal(body.error.code, 'CORS_FORBIDDEN');

    const sameOriginRes = await fetch(`${serverCtx.baseUrl}/health`, {
      headers: { Origin: serverCtx.baseUrl }
    });
    assert.equal(sameOriginRes.status, 200);
  });

  it('validate middleware rejects unknown keys cleanly', () => {
    const middleware = validate({
      body: z.strictObject({ name: z.string().min(1) })
    });
    const req = { body: { name: 'Rent', unexpected: true }, query: {}, params: {} };
    let capturedErr = null;
    middleware(req, {}, (err) => {
      capturedErr = err;
    });
    assert.ok(capturedErr);
    assert.equal(capturedErr.statusCode, 400);
    assert.equal(capturedErr.code, 'VALIDATION_ERROR');
  });

  it('redacts sensitive fields in pino logs', () => {
    const chunks = [];
    const stream = new PassThrough();
    stream.on('data', (chunk) => chunks.push(chunk.toString('utf8')));

    const testLogger = pino({ redact: { paths: REDACT_PATHS, censor: '[REDACTED]' } }, stream);
    testLogger.info({ body: { password: 'MySecretPassword', bvn: '22222222222', nin: '70123456789' } }, 'test');

    const line = chunks.join('');
    assert.equal(line.includes('MySecretPassword'), false);
    assert.equal(line.includes('22222222222'), false);
    assert.equal(line.includes('70123456789'), false);
    assert.match(line, /\[REDACTED\]/);
  });

  it('rate limiter returns standard 429 envelope when limit exceeded', async () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 1 });
    const req = {
      ip: '127.0.0.1',
      method: 'GET',
      originalUrl: '/test',
      headers: {},
      app: { get: () => false }
    };
    const makeRes = () => {
      const headers = {};
      return {
        statusCode: 200,
        body: null,
        setHeader: (k, v) => {
          headers[k] = v;
        },
        getHeader: (k) => headers[k],
        status(code) {
          this.statusCode = code;
          return this;
        },
        json(payload) {
          this.body = payload;
          return this;
        }
      };
    };

    const res1 = makeRes();
    let passedFirst = false;
    await limiter(req, res1, () => {
      passedFirst = true;
    });
    assert.equal(passedFirst, true);

    const res2 = makeRes();
    await limiter(req, res2, () => {});
    assert.equal(res2.statusCode, 429);
    assert.equal(res2.body.success, false);
    assert.equal(res2.body.error.code, 'RATE_LIMITED');
  });
});
