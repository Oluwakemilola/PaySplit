import { z } from 'zod';
import {
  KYC_STATUSES,
  SALARY_PAYMENT_SOURCES,
  SALARY_PAYMENT_STATUSES
} from '../config/constants.js';

const objectIdString = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid identifier');

export const idParamSchema = {
  params: z.strictObject({
    id: objectIdString
  })
};

export const listAdminUsersSchema = {
  query: z.strictObject({
    q: z.string().trim().min(1).max(100).optional(),
    kycStatus: z.enum(Object.values(KYC_STATUSES)).optional(),
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional()
  })
};

export const listAdminSalaryTxSchema = {
  query: z.strictObject({
    userId: objectIdString.optional(),
    status: z.enum(Object.values(SALARY_PAYMENT_STATUSES)).optional(),
    source: z.enum(Object.values(SALARY_PAYMENT_SOURCES)).optional(),
    from: z.string().datetime({ offset: true }).or(z.string().date()).optional(),
    to: z.string().datetime({ offset: true }).or(z.string().date()).optional(),
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional()
  })
};

export const createAdminPayinSchema = {
  body: z.strictObject({
    userId: objectIdString,
    amount: z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
  })
};

export const listAdminPayinsSchema = {
  query: z.strictObject({
    userId: objectIdString.optional(),
    status: z.enum(['PENDING', 'PROCESSED', 'FAILED']).optional(),
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional()
  })
};

export const listReconciliationSchema = {
  query: z.strictObject({
    status: z.enum(['OPEN', 'RESOLVED']).optional(),
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional()
  })
};

export const updateAdminMeSchema = {
  body: z
    .strictObject({
      firstName: z.string().trim().min(1).max(80).optional(),
      lastName: z.string().trim().min(1).max(80).optional(),
      phone: z
        .string()
        .trim()
        .regex(/^\+234[789]\d{9}$/, 'Phone number must be a valid Nigerian E.164 number (+234...)')
        .optional()
    })
    .refine((data) => Object.keys(data).length > 0, {
      message: 'At least one field must be provided'
    })
};
