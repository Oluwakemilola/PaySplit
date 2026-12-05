import { Router } from 'express';
import { requireEmailVerified } from '../middlewares/requireEmailVerified.js';
import { validate } from '../middlewares/validate.js';
import { updateMeSchema, updateNotificationPrefsSchema } from '../validators/me.js';

export function createMeRouter({ meController, authenticate }) {
  const router = Router();

  router.use(authenticate);

  router.get('/', meController.getMe);
  router.patch('/', requireEmailVerified, validate(updateMeSchema), meController.updateMe);
  router.get('/export', meController.exportData);
  router.get('/notification-preferences', meController.getNotificationPreferences);
  router.patch(
    '/notification-preferences',
    requireEmailVerified,
    validate(updateNotificationPrefsSchema),
    meController.updateNotificationPreferences
  );

  return router;
}
