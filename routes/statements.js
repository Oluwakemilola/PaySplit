import { Router } from 'express';
import { requireEmailVerified } from '../middlewares/requireEmailVerified.js';
import { validate } from '../middlewares/validate.js';
import { statementQuerySchema } from '../validators/readApis.js';

export function createStatementsRouter({ transactionsController, authenticate }) {
  const router = Router();

  router.get(
    '/',
    authenticate,
    requireEmailVerified,
    validate(statementQuerySchema),
    transactionsController.getStatement
  );

  return router;
}
