import { Router } from 'express';
import { requireEmailVerified } from '../middlewares/requireEmailVerified.js';
import { requireKycApproved } from '../middlewares/requireKycApproved.js';
import { validate } from '../middlewares/validate.js';
import {
  createWalletSchema,
  listWalletsSchema,
  moveToSalarySchema,
  updateWalletSchema,
  walletIdParamSchema
} from '../validators/wallet.js';

export function createWalletsRouter({ walletController, authenticate, idempotency, limiters }) {
  const router = Router();

  router.use(authenticate, requireEmailVerified);

  router.post('/', validate(createWalletSchema), walletController.create);
  router.get('/', validate(listWalletsSchema), walletController.list);
  router.get('/:id', validate(walletIdParamSchema), walletController.getById);
  router.patch('/:id', validate(updateWalletSchema), walletController.update);
  router.delete('/:id', validate(walletIdParamSchema), walletController.remove);
  router.post(
    '/:id/move-to-salary',
    requireKycApproved,
    limiters.sensitive,
    validate(moveToSalarySchema),
    idempotency,
    walletController.moveToSalary
  );

  return router;
}
