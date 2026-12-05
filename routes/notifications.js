import { Router } from 'express';
import { validate } from '../middlewares/validate.js';
import { listNotificationsSchema, notificationIdParamSchema } from '../validators/readApis.js';

export function createNotificationsRouter({ notificationsController, authenticate }) {
  const router = Router();

  router.use(authenticate);

  router.get('/', validate(listNotificationsSchema), notificationsController.list);
  router.post('/read-all', notificationsController.markAllRead);
  router.patch('/:id/read', validate(notificationIdParamSchema), notificationsController.markRead);

  return router;
}
