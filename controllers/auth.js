import { sendCreated, sendSuccess } from '../utils/response.js';

function reqMeta(req) {
  return {
    ip: req.ip || null,
    userAgent: req.get('user-agent') || null,
    requestId: req.requestId || null
  };
}

export function createAuthController({ authService }) {
  return {
    async signup(req, res) {
      const result = await authService.signup(req.validated.body, reqMeta(req));
      return sendCreated(res, {
        message: 'Account created. Check your email for the verification code.',
        data: result
      });
    },

    async verifyEmail(req, res) {
      const result = await authService.verifyEmail(req.validated.body, reqMeta(req));
      return sendSuccess(res, {
        message: 'Email verified successfully',
        data: result
      });
    },

    async resendVerification(req, res) {
      const result = await authService.resendVerification(req.validated.body, reqMeta(req));
      return sendSuccess(res, {
        message: 'If the account exists and is unverified, a verification code has been sent.',
        data: result
      });
    },

    async login(req, res) {
      const result = await authService.login(req.validated.body, reqMeta(req));
      return sendSuccess(res, {
        message: 'Signed in successfully',
        data: result
      });
    },

    async refresh(req, res) {
      const result = await authService.refresh(req.validated.body, reqMeta(req));
      return sendSuccess(res, {
        message: 'Token refreshed',
        data: result
      });
    },

    async logout(req, res) {
      await authService.logout(
        {
          sessionId: req.sessionId,
          userId: req.user.id,
          role: req.user.role
        },
        reqMeta(req)
      );
      return sendSuccess(res, { message: 'Signed out successfully', data: null });
    },

    async forgotPassword(req, res) {
      const result = await authService.forgotPassword(req.validated.body, reqMeta(req));
      return sendSuccess(res, {
        message: 'If an account with that email exists, a reset code has been sent.',
        data: result
      });
    },

    async resetPassword(req, res) {
      await authService.resetPassword(req.validated.body, reqMeta(req));
      return sendSuccess(res, {
        message: 'Password has been reset successfully',
        data: null
      });
    },

    async changePassword(req, res) {
      await authService.changePassword(
        {
          userId: req.user.id,
          currentPassword: req.validated.body.currentPassword,
          newPassword: req.validated.body.newPassword
        },
        reqMeta(req)
      );
      return sendSuccess(res, {
        message: 'Password changed successfully',
        data: null
      });
    }
  };
}
