import { z } from 'zod';
import { BENEFICIARY_CATEGORIES } from '../config/constants.js';

const objectIdParam = z.strictObject({
  id: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid beneficiary ID')
});

const nubanSchema = z
  .string()
  .trim()
  .regex(/^\d{10}$/, 'Account number must be 10 digits');

export const listBanksSchema = {
  query: z.strictObject({
    country: z.string().trim().min(2).max(40).optional()
  })
};

export const resolveAccountSchema = {
  body: z.strictObject({
    accountNumber: nubanSchema,
    bankCode: z.string().trim().min(2).max(20)
  })
};

export const createBeneficiarySchema = {
  body: z.strictObject({
    name: z.string().trim().min(1).max(100),
    category: z.enum(BENEFICIARY_CATEGORIES),
    bankCode: z.string().trim().min(2).max(20),
    bankName: z.string().trim().min(1).max(100),
    accountNumber: nubanSchema,
    narration: z.string().trim().max(120).nullable().optional()
  })
};

export const beneficiaryIdParamSchema = {
  params: objectIdParam
};

export const listBeneficiariesSchema = {
  query: z.strictObject({
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional()
  })
};

export const updateBeneficiarySchema = {
  params: objectIdParam,
  body: z
    .strictObject({
      name: z.string().trim().min(1).max(100).optional(),
      category: z.enum(BENEFICIARY_CATEGORIES).optional(),
      bankCode: z.string().trim().min(2).max(20).optional(),
      bankName: z.string().trim().min(1).max(100).optional(),
      accountNumber: nubanSchema.optional(),
      narration: z.string().trim().max(120).nullable().optional()
    })
    .refine((data) => Object.keys(data).length > 0, {
      message: 'At least one field must be provided'
    })
};
