import { parsePagination } from '../utils/pagination.js';
import { sendSuccess } from '../utils/response.js';

export function createNotificationsController({ notificationService }) {
  return {
    async list(req, res) {
      const pagination = parsePagination(req.validated.query);
      const unreadOnly = req.validated.query?.unreadOnly === 'true';
      const { items, total, unreadCount, page, limit } =
        await notificationService.listNotifications(req.user.id, {
          unreadOnly,
          ...pagination
        });
      return sendSuccess(res, {
        message: 'Notifications retrieved',
        data: items,
        meta: { page, limit, total, unreadCount }
      });
    },

    async markRead(req, res) {
      const notification = await notificationService.markAsRead(
        req.user.id,
        req.validated.params.id
      );
      return sendSuccess(res, {
        message: 'Notification marked as read',
        data: notification
      });
    },

    async markAllRead(req, res) {
      const result = await notificationService.markAllAsRead(req.user.id);
      return sendSuccess(res, {
        message: 'All notifications marked as read',
        data: result
      });
    }
  };
}
