import assert from 'node:assert/strict';

const baseUrl = (process.argv[2] || process.env.PAYSPLIT_BASE_URL || 'http://localhost:4000').replace(
  /\/+$/,
  ''
);

async function requestJson(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, options);
  const contentType = response.headers.get('content-type') || '';
  const body = contentType.includes('application/json')
    ? await response.json()
    : await response.text();
  return { response, body };
}

async function runSmoke() {
  console.log(`Running PaySplit live smoke check against ${baseUrl}`);

  const health = await requestJson('/health');
  assert.equal(health.response.status, 200, 'GET /health must return 200');
  assert.equal(health.body?.success, true);
  assert.equal(health.body?.data?.status, 'ok');
  assert.equal(health.response.headers.get('x-content-type-options'), 'nosniff');
  console.log('PASS GET /health');

  const ready = await requestJson('/ready');
  assert.equal(ready.response.status, 200, 'GET /ready must return 200 when database is ready');
  assert.equal(ready.body?.data?.database, 'connected');
  console.log('PASS GET /ready');

  const docs = await requestJson('/docs/');
  assert.equal(docs.response.status, 200, 'GET /docs/ must serve Swagger UI');
  assert.equal(String(docs.body).toLowerCase().includes('swagger'), true);
  console.log('PASS GET /docs/');

  const unauthMe = await requestJson('/api/v1/me');
  assert.equal(unauthMe.response.status, 401, 'Unauthenticated GET /api/v1/me must return 401');
  console.log('PASS auth guard on GET /api/v1/me -> 401');

  const badWebhook = await requestJson('/api/v1/webhooks/paystack', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-paystack-signature': 'invalid-signature'
    },
    body: JSON.stringify({ event: 'charge.success', data: { reference: 'smoke-bad' } })
  });
  assert.equal(badWebhook.response.status, 401);
  assert.equal(badWebhook.body?.error?.code, 'INVALID_WEBHOOK_SIGNATURE');
  console.log('PASS Paystack signature guard -> 401');

  const badSweep = await requestJson('/api/v1/internal/jobs/sweep', {
    method: 'POST',
    headers: { 'x-jobs-secret': 'wrong-smoke-secret' }
  });
  assert.equal(badSweep.response.status, 401);
  console.log('PASS sweeper secret guard -> 401');

  if (process.env.JOBS_SECRET) {
    const goodSweep = await requestJson('/api/v1/internal/jobs/sweep', {
      method: 'POST',
      headers: { 'x-jobs-secret': process.env.JOBS_SECRET }
    });
    assert.equal(goodSweep.response.status, 200);
    assert.equal(goodSweep.body?.success, true);
    console.log('PASS authenticated POST /api/v1/internal/jobs/sweep -> 200');
  }

  if (process.env.ADMIN_SEED_EMAIL && process.env.ADMIN_SEED_PASSWORD) {
    const login = await requestJson('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: process.env.ADMIN_SEED_EMAIL,
        password: process.env.ADMIN_SEED_PASSWORD
      })
    });
    assert.equal(login.response.status, 200, 'Admin login must succeed');
    const token = login.body?.data?.tokens?.accessToken;
    assert.ok(token, 'Admin login must return accessToken');

    const stats = await requestJson('/api/v1/admin/stats', {
      headers: { authorization: `Bearer ${token}` }
    });
    assert.equal(stats.response.status, 200);

    const recon = await requestJson('/api/v1/admin/reconciliation', {
      headers: { authorization: `Bearer ${token}` }
    });
    assert.equal(recon.response.status, 200);
    console.log('PASS admin login, stats, and reconciliation -> 200');
  }

  console.log('All PaySplit smoke checks passed.');
}

runSmoke().catch((error) => {
  console.error('Smoke check failed:', error.message);
  process.exit(1);
});
