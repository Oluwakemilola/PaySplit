import { z } from 'zod';
import { KYC_ID_TYPES } from '../config/constants.js';

export const submitIdentitySchema = {
  body: z.strictObject({
    idType: z.enum([KYC_ID_TYPES.BVN, KYC_ID_TYPES.NIN]),
    idNumber: z
      .string()
      .trim()
      .regex(/^\d{11}$/, 'BVN or NIN must be exactly 11 digits')
  })
};

export const confirmIdentitySchema = {
  body: z.strictObject({
    code: z.string().trim().min(4).max(12)
  })
};

export const submitLivenessSchema = {
  body: z.strictObject({
    image: z
      .string()
      .trim()
      .min(32, 'Selfie image payload is required')
      .max(2_000_000, 'Selfie image payload is too large')
  })
};
