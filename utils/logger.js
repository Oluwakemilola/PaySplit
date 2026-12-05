import pino from 'pino';

export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-paystack-signature"]',
  'req.headers["paystack-signature"]',
  'req.headers["x-verifyme-signature"]',
  'req.headers["x-qoreid-signature"]',
  'req.headers["x-jobs-secret"]',
  'secret',
  'secretKey',
  'PAYSTACK_SECRET_KEY',
  'QOREID_SECRET',
  'SMTP_PASS',
  'JWT_ACCESS_SECRET',
  'JWT_REFRESH_SECRET',
  'ENCRYPTION_KEY',
  'JOBS_SECRET',
  '*.password',
  '*.confirmPassword',
  '*.currentPassword',
  '*.newPassword',
  '*.passwordHash',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.otp',
  '*.bvn',
  '*.nin',
  '*.accountNumber',
  '*.secret',
  '*.secretKey',
  '*.PAYSTACK_SECRET_KEY',
  '*.QOREID_SECRET',
  '*.SMTP_PASS',
  '*.JWT_ACCESS_SECRET',
  '*.JWT_REFRESH_SECRET',
  '*.ENCRYPTION_KEY',
  '*.JOBS_SECRET'
];

export function createLogger(options = {}) {
  const level = options.level || (process.env.NODE_ENV === 'test' ? 'silent' : 'info');
  return pino({
    level,
    base: { service: 'paysplit-api' },
    redact: {
      paths: REDACT_PATHS,
      censor: '[REDACTED]'
    }
  });
}

export const logger = createLogger();
