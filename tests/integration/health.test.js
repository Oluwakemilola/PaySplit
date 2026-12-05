import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { clearTestDatabase, connectTestDatabase, disconnectTestDatabase } from '../helpers/db.js';
import { startTestServer } from '../helpers/testApp.js';

describe('Integration: Ops health & readiness against Atlas _test DB', () => {
  let serverCtx;

  before(async () => {
    await connectTestDatabase();
    await clearTestDatabase();
    serverCtx = await startTestServer();
  });

  after(async () => {
    await serverCtx?.close();
    await clearTestDatabase();
    await disconnectTestDatabase();
  });

  it('returns 200 on /health and /ready when connected to Atlas _test DB', async () => {
    const healthRes = await fetch(`${serverCtx.baseUrl}/health`);
    assert.equal(healthRes.status, 200);

    const readyRes = await fetch(`${serverCtx.baseUrl}/ready`);
    assert.equal(readyRes.status, 200);
    const readyBody = await readyRes.json();
    assert.equal(readyBody.success, true);
    assert.equal(readyBody.data.database, 'connected');
  });
});
