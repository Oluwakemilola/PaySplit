import { Router } from 'express';
import { requireEmailVerified } from '../middlewares/requireEmailVerified.js';
import { requireKycApproved } from '../middlewares/requireKycApproved.js';
import { validate } from '../middlewares/validate.js';
import {
  listSplitsSchema,
  retryItemParamSchema,
  runNowSchema,
  splitIdParamSchema
} from '../validators/splits.js';

export function createSplitsRouter({
  splitsController,
  authenticate,
  idempotency,
  limiters
}) {
  const router = Router();

  router.use(authenticate, requireEmailVerified);

  router.get('/', validate(listSplitsSchema), splitsController.list);
  router.get('/run-now/preview', requireKycApproved, splitsController.previewRunNow);
  router.post(
    '/run-now',
    requireKycApproved,
    limiters.sensitive,
    validate(runNowSchema),
    idempotency,
    splitsController.confirmRunNow
  );
  router.post(
    '/items/:itemId/retry',
    requireKycApproved,
    limiters.sensitive,
    validate(retryItemParamSchema),
    idempotency,
    splitsController.retryItem
  );
  router.get('/:id', validate(splitIdParamSchema), splitsController.getById);

  return router;
}
