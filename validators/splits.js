import { z } from 'zod';

const objectIdString = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid identifier');

export const listSplitsSchema = {
  query: z.strictObject({
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional()
  })
};

export const splitIdParamSchema = {
  params: z.strictObject({
    id: objectIdString
  })
};

export const runNowSchema = {
  body: z
    .strictObject({
      salaryPaymentId: objectIdString.optional()
    })
    .optional()
    .default({})
};

export const retryItemParamSchema = {
  params: z.strictObject({
    itemId: objectIdString
  })
};
