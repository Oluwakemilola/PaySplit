import { z } from 'zod';

export const updateMeSchema = {
  body: z
    .strictObject({
      country: z.literal('NG').optional(),
      phone: z
        .string()
        .trim()
        .regex(/^\+234[789]\d{9}$/, 'Phone number must be a valid Nigerian E.164 number (+234...)')
        .optional(),
      employerName: z.string().trim().min(1).max(120).optional(),
      monthlySalary: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
      expectedPayday: z.number().int().min(1).max(31).optional()
    })
    .refine((data) => Object.keys(data).length > 0, {
      message: 'At least one profile field must be provided'
    })
};

export const updateNotificationPrefsSchema = {
  body: z
    .strictObject({
      emailSplits: z.boolean().optional(),
      emailReceipts: z.boolean().optional(),
      emailReminders: z.boolean().optional(),
      emailMonthlySummary: z.boolean().optional()
    })
    .refine((data) => Object.keys(data).length > 0, {
      message: 'At least one preference field must be provided'
    })
};
