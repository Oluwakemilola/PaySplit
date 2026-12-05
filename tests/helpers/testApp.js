import { createApp } from '../../app.js';
import { validateEnv } from '../../config/env.js';
import { logger } from '../../utils/logger.js';

if (!process.env.DEBUG_TEST_LOGS) {
  logger.level = 'silent';
}

export function buildTestEnv(overrides = {}) {
  return validateEnv({
    NODE_ENV: 'test',
    PORT: '4000',
    MONGODB_URI: process.env.MONGODB_URI || 'mongodb://localhost:27017/paysplit_test',
    CLIENT_URLS: 'http://localhost:3000',
    JWT_ACCESS_SECRET: 'test-access-secret-must-be-at-least-32-chars',
    JWT_REFRESH_SECRET: 'test-refresh-secret-must-be-different-32-chars',
    ACCESS_TOKEN_TTL: '15m',
    REFRESH_TOKEN_TTL_DAYS: '7',
    ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
    PAYSTACK_SECRET_KEY: 'sk_test_dummy_key_for_unit_tests',
    PAYSTACK_BASE_URL: 'https://api.paystack.co',
    DOJAH_APP_ID: 'dojah_test_app',
    DOJAH_SECRET_KEY: 'dojah_test_secret',
    DOJAH_BASE_URL: 'https://sandbox.dojah.io',
    DOJAH_WEBHOOK_SECRET: '',
    SMTP_HOST: 'sandbox.smtp.mailtrap.io',
    SMTP_PORT: '2525',
    SMTP_USER: 'mailtrap_user',
    SMTP_PASS: 'mailtrap_pass',
    EMAIL_FROM: 'PaySplit <no-reply@paysplit.local>',
    JOBS_SECRET: 'test-jobs-secret-16-chars',
    ADMIN_SEED_EMAIL: 'admin@paysplit.local',
    ADMIN_SEED_PASSWORD: 'StrongAdminPassword123!',
    LIMIT_PER_TRANSFER_KOBO: '50000000',
    LIMIT_DAILY_KOBO: '200000000',
    ...overrides
  });
}

export async function startTestServer(options = {}) {
  const env = buildTestEnv(options.envOverrides);
  const app = createApp({ env, ...options });

  await new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const address = server.address();
      options._server = server;
      options._baseUrl = `http://127.0.0.1:${address.port}`;
      resolve();
    });
  });

  return {
    app,
    env,
    baseUrl: options._baseUrl,
    close: () =>
      new Promise((resolve, reject) => {
        options._server.close((err) => (err ? reject(err) : resolve()));
      })
  };
}
