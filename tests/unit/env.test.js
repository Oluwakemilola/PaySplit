import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import dotenv from 'dotenv';
import { ENV_KEYS, validateEnv } from '../../config/env.js';
import { assertTestDatabaseUri } from '../helpers/db.js';
import { buildTestEnv } from '../helpers/testApp.js';

describe('config/env & test db guard', () => {
  it('validates a complete configuration', () => {
    const env = buildTestEnv();
    assert.equal(env.NODE_ENV, 'test');
    assert.deepEqual(env.CLIENT_URLS, ['http://localhost:3000']);
    assert.equal(env.LIMIT_PER_TRANSFER_KOBO, 50_000_000);
  });

  it('fails fast when required env variables are missing or invalid', () => {
    assert.throws(() => validateEnv({}), /Invalid environment configuration/);
    assert.throws(
      () =>
        buildTestEnv({
          ENCRYPTION_KEY: 'too-short'
        }),
      /ENCRYPTION_KEY/
    );
    assert.throws(
      () =>
        buildTestEnv({
          JWT_ACCESS_SECRET: 'same-secret-must-be-at-least-32-chars-long',
          JWT_REFRESH_SECRET: 'same-secret-must-be-at-least-32-chars-long'
        }),
      /must differ/
    );
  });

  it('refuses integration test URIs whose database name does not end in _test', () => {
    assert.equal(
      assertTestDatabaseUri('mongodb+srv://user:pass@cluster.mongodb.net/paysplit_test?retryWrites=true'),
      'paysplit_test'
    );
    assert.throws(
      () => assertTestDatabaseUri('mongodb+srv://user:pass@cluster.mongodb.net/paysplit_prod'),
      /must end with "_test"/
    );
    assert.throws(() => assertTestDatabaseUri(''), /required/);
  });

  it('keeps .env.development.example variable names aligned with config/env.js', () => {
    const examplePath = path.resolve(process.cwd(), '.env.development.example');
    const parsedExample = dotenv.parse(fs.readFileSync(examplePath, 'utf8'));
    const exampleKeys = Object.keys(parsedExample).sort();
    const schemaKeys = [...ENV_KEYS].sort();

    assert.deepEqual(exampleKeys, schemaKeys);
    const validated = validateEnv(parsedExample);
    assert.equal(validated.DOJAH_SECRET_KEY, parsedExample.DOJAH_SECRET_KEY);
  });
});
