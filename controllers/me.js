import { sendSuccess } from '../utils/response.js';

function reqMeta(req) {
  return {
    ip: req.ip || null,
    userAgent: req.get('user-agent') || null,
    requestId: req.requestId || null
  };
}

export function createMeController({ userService, dataExportService }) {
  return {
    async getMe(req, res) {
      const profile = await userService.getMe(req.user.id);
      return sendSuccess(res, { message: 'Profile retrieved', data: profile });
    },

    async updateMe(req, res) {
      const profile = await userService.updateMe(req.user.id, req.validated.body, reqMeta(req));
      return sendSuccess(res, { message: 'Profile updated', data: profile });
    },

    async getNotificationPreferences(req, res) {
      const prefs = await userService.getNotificationPreferences(req.user.id);
      return sendSuccess(res, { message: 'Notification preferences retrieved', data: prefs });
    },

    async updateNotificationPreferences(req, res) {
      const prefs = await userService.updateNotificationPreferences(
        req.user.id,
        req.validated.body,
        reqMeta(req)
      );
      return sendSuccess(res, { message: 'Notification preferences updated', data: prefs });
    },

    async exportData(req, res) {
      const payload = await dataExportService.exportUserData(req.user.id);
      return sendSuccess(res, { message: 'User data exported', data: payload });
    }
  };
}
