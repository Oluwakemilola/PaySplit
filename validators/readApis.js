import { z } from 'zod';
import { TRANSACTION_TYPES } from '../config/constants.js';

const objectIdString = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid identifier');

export const listTransactionsSchema = {
  query: z.strictObject({
    type: z.enum(Object.values(TRANSACTION_TYPES)).optional(),
    status: z.enum(['PENDING', 'SUCCESS', 'FAILED', 'REVERSED', 'UNCERTAIN']).optional(),
    walletId: objectIdString.optional(),
    beneficiaryId: objectIdString.optional(),
    from: z.string().datetime({ offset: true }).or(z.string().date()).optional(),
    to: z.string().datetime({ offset: true }).or(z.string().date()).optional(),
    q: z.string().trim().min(1).max(100).optional(),
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional()
  })
};

export const transactionIdParamSchema = {
  params: z.strictObject({
    id: objectIdString
  })
};

export const statementQuerySchema = {
  query: z.strictObject({
    from: z.string().datetime({ offset: true }).or(z.string().date()),
    to: z.string().datetime({ offset: true }).or(z.string().date()),
    format: z.enum(['csv']).optional().default('csv')
  })
};

export const dashboardQuerySchema = {
  query: z.strictObject({
    from: z.string().datetime({ offset: true }).or(z.string().date()).optional(),
    to: z.string().datetime({ offset: true }).or(z.string().date()).optional()
  })
};

export const cashflowQuerySchema = {
  query: z.strictObject({
    months: z.coerce.number().int().min(1).max(12).optional()
  })
};

export const allocationQuerySchema = {
  query: z.strictObject({
    from: z.string().datetime({ offset: true }).or(z.string().date()).optional(),
    to: z.string().datetime({ offset: true }).or(z.string().date()).optional()
  })
};

export const listNotificationsSchema = {
  query: z.strictObject({
    unreadOnly: z.enum(['true', 'false']).optional(),
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional()
  })
};

export const notificationIdParamSchema = {
  params: z.strictObject({
    id: objectIdString
  })
};
