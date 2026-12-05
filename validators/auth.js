import { z } from 'zod';

const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters')
  .regex(/[A-Z]/, 'Password must include at least one uppercase letter')
  .regex(/[a-z]/, 'Password must include at least one lowercase letter')
  .regex(/\d/, 'Password must include at least one digit');

const otpSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, 'Verification code must be 6 digits');

export const signupSchema = {
  body: z
    .strictObject({
      firstName: z.string().trim().min(1).max(80),
      lastName: z.string().trim().min(1).max(80),
      email: z.string().trim().email().max(254),
      password: passwordSchema,
      confirmPassword: z.string().min(1)
    })
    .refine((data) => data.password === data.confirmPassword, {
      path: ['confirmPassword'],
      message: 'Passwords do not match'
    })
};

export const verifyEmailSchema = {
  body: z.strictObject({
    email: z.string().trim().email().max(254),
    otp: otpSchema
  })
};

export const resendVerificationSchema = {
  body: z.strictObject({
    email: z.string().trim().email().max(254)
  })
};

export const loginSchema = {
  body: z.strictObject({
    email: z.string().trim().email().max(254),
    password: z.string().min(1).max(128)
  })
};

export const refreshSchema = {
  body: z.strictObject({
    refreshToken: z.string().min(1)
  })
};

export const forgotPasswordSchema = {
  body: z.strictObject({
    email: z.string().trim().email().max(254)
  })
};

export const resetPasswordSchema = {
  body: z
    .strictObject({
      email: z.string().trim().email().max(254),
      otp: otpSchema,
      newPassword: passwordSchema,
      confirmPassword: z.string().min(1)
    })
    .refine((data) => data.newPassword === data.confirmPassword, {
      path: ['confirmPassword'],
      message: 'Passwords do not match'
    })
};

export const changePasswordSchema = {
  body: z
    .strictObject({
      currentPassword: z.string().min(1).max(128),
      newPassword: passwordSchema,
      confirmPassword: z.string().min(1)
    })
    .refine((data) => data.newPassword === data.confirmPassword, {
      path: ['confirmPassword'],
      message: 'Passwords do not match'
    })
};
