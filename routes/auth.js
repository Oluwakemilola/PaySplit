import { Router } from 'express';
import { validate } from '../middlewares/validate.js';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  refreshSchema,
  resendVerificationSchema,
  resetPasswordSchema,
  signupSchema,
  verifyEmailSchema
} from '../validators/auth.js';

export function createAuthRouter({ authController, authenticate, limiters }) {
  const router = Router();

  router.post('/signup', limiters.auth, validate(signupSchema), authController.signup);
  router.post('/verify-email', limiters.otp, validate(verifyEmailSchema), authController.verifyEmail);
  router.post(
    '/resend-verification',
    limiters.otp,
    validate(resendVerificationSchema),
    authController.resendVerification
  );
  router.post('/login', limiters.auth, validate(loginSchema), authController.login);
  router.post('/refresh', limiters.auth, validate(refreshSchema), authController.refresh);
  router.post('/logout', authenticate, authController.logout);
  router.post('/forgot-password', limiters.otp, validate(forgotPasswordSchema), authController.forgotPassword);
  router.post('/reset-password', limiters.otp, validate(resetPasswordSchema), authController.resetPassword);
  router.post(
    '/change-password',
    authenticate,
    limiters.sensitive,
    validate(changePasswordSchema),
    authController.changePassword
  );

  return router;
}
