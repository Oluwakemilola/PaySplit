import { z } from 'zod';
import { WALLET_CATEGORIES } from '../config/constants.js';

const objectIdParam = z.strictObject({
  id: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid wallet ID')
});

export const createWalletSchema = {
  body: z.strictObject({
    name: z.string().trim().min(1).max(80),
    category: z.enum(WALLET_CATEGORIES),
    targetAmount: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().optional(),
    description: z.string().trim().max(240).nullable().optional()
  })
};

export const walletIdParamSchema = {
  params: objectIdParam
};

export const listWalletsSchema = {
  query: z.strictObject({
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional()
  })
};

export const updateWalletSchema = {
  params: objectIdParam,
  body: z
    .strictObject({
      name: z.string().trim().min(1).max(80).optional(),
      category: z.enum(WALLET_CATEGORIES).optional(),
      targetAmount: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().optional(),
      description: z.string().trim().max(240).nullable().optional()
    })
    .refine((data) => Object.keys(data).length > 0, {
      message: 'At least one field must be provided'
    })
};

export const moveToSalarySchema = {
  params: objectIdParam,
  body: z.strictObject({
    amount: z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
  })
};
