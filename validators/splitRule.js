import { z } from 'zod';
import {
  ALLOCATION_TYPES,
  DESTINATION_TYPES,
  LIMITS,
  SPLIT_RULE_STATUSES
} from '../config/constants.js';

const objectIdString = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid identifier');

const objectIdParam = z.strictObject({
  id: objectIdString
});

export const createSplitRuleSchema = {
  body: z.strictObject({
    name: z.string().trim().min(1).max(100),
    destinationType: z.enum([DESTINATION_TYPES.WALLET, DESTINATION_TYPES.BENEFICIARY]),
    destinationId: objectIdString,
    allocationType: z.enum([ALLOCATION_TYPES.FIXED, ALLOCATION_TYPES.PERCENTAGE]),
    value: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    priority: z.number().int().min(LIMITS.PRIORITY_MIN).max(LIMITS.PRIORITY_MAX)
  })
};

export const splitRuleIdParamSchema = {
  params: objectIdParam
};

export const listSplitRulesSchema = {
  query: z.strictObject({
    status: z
      .enum([
        SPLIT_RULE_STATUSES.DRAFT,
        SPLIT_RULE_STATUSES.ACTIVE,
        SPLIT_RULE_STATUSES.PAUSED
      ])
      .optional(),
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional()
  })
};

export const updateSplitRuleSchema = {
  params: objectIdParam,
  body: z
    .strictObject({
      name: z.string().trim().min(1).max(100).optional(),
      allocationType: z.enum([ALLOCATION_TYPES.FIXED, ALLOCATION_TYPES.PERCENTAGE]).optional(),
      value: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
      priority: z.number().int().min(LIMITS.PRIORITY_MIN).max(LIMITS.PRIORITY_MAX).optional()
    })
    .refine((data) => Object.keys(data).length > 0, {
      message: 'At least one field must be provided'
    })
};
