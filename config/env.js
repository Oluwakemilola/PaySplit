import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  MONGODB_URI: z.string().min(1, 'MONGODB_URI is required'),
  CLIENT_URLS: z
    .string()
    .min(1, 'CLIENT_URLS is required')
    .transform((raw) =>
      raw
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
    )
    .refine((list) => list.length > 0, 'CLIENT_URLS must contain at least one origin'),
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
  ACCESS_TOKEN_TTL: z.string().min(1).default('15m'),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  ENCRYPTION_KEY: z
    .string()
    .min(1, 'ENCRYPTION_KEY is required')
    .refine((val) => Buffer.from(val, 'base64').length === 32, {
      message: 'ENCRYPTION_KEY must decode from base64 to exactly 32 bytes for AES-256-GCM'
    }),
  PAYSTACK_SECRET_KEY: z.string().min(1, 'PAYSTACK_SECRET_KEY is required'),
  PAYSTACK_BASE_URL: z.string().url().default('https://api.paystack.co'),
  MOCK_PAYSTACK_DVA: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  DOJAH_APP_ID: z.string().min(1, 'DOJAH_APP_ID is required'),
  DOJAH_SECRET_KEY: z.string().min(1, 'DOJAH_SECRET_KEY is required'),
  DOJAH_BASE_URL: z.string().url().default('https://sandbox.dojah.io'),
  SMTP_HOST: z.string().min(1, 'SMTP_HOST is required'),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(2525),
  SMTP_USER: z.string().min(1, 'SMTP_USER is required'),
  SMTP_PASS: z.string().min(1, 'SMTP_PASS is required'),
  EMAIL_FROM: z.string().min(1, 'EMAIL_FROM is required'),
  JOBS_SECRET: z.string().min(16, 'JOBS_SECRET must be at least 16 characters'),
  ADMIN_SEED_EMAIL: z.string().email('ADMIN_SEED_EMAIL must be a valid email'),
  ADMIN_SEED_PASSWORD: z.string().min(12, 'ADMIN_SEED_PASSWORD must be at least 12 characters'),
  LIMIT_PER_TRANSFER_KOBO: z.coerce.number().int().min(0).default(50_000_000),
  LIMIT_DAILY_KOBO: z.coerce.number().int().min(0).default(200_000_000)
});

export const ENV_KEYS = Object.freeze(Object.keys(envSchema.shape));

let cachedEnv = null;

function loadDotenvFile(nodeEnv) {
  // Production relies on platform-injected environment variables rather than local files.
  if (nodeEnv === 'production') {
    return;
  }
  const envFile = `.env.${nodeEnv}.local`;
  dotenv.config({ path: path.resolve(process.cwd(), envFile) });
}

export function validateEnv(rawEnv = process.env) {
  const result = envSchema.safeParse(rawEnv);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  if (result.data.JWT_ACCESS_SECRET === result.data.JWT_REFRESH_SECRET) {
    throw new Error('Invalid environment configuration: JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must differ');
  }

  return Object.freeze(result.data);
}

export function loadEnv() {
  const nodeEnv = process.env.NODE_ENV || 'development';
  loadDotenvFile(nodeEnv);
  cachedEnv = validateEnv(process.env);
  return cachedEnv;
}

export function getEnv() {
  if (!cachedEnv) {
    return loadEnv();
  }
  return cachedEnv;
}
