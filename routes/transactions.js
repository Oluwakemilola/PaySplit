import { Router } from 'express';
import { requireEmailVerified } from '../middlewares/requireEmailVerified.js';
import { validate } from '../middlewares/validate.js';
import {
  listTransactionsSchema,
  transactionIdParamSchema
} from '../validators/readApis.js';

export function createTransactionsRouter({ transactionsController, authenticate }) {
  const router = Router();

  router.use(authenticate, requireEmailVerified);

  router.get('/', validate(listTransactionsSchema), transactionsController.list);
  router.get('/:id', validate(transactionIdParamSchema), transactionsController.getById);
  router.get('/:id/receipt', validate(transactionIdParamSchema), transactionsController.getReceipt);

  return router;
}
