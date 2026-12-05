import { Router } from 'express';
import { validate } from '../middlewares/validate.js';
import { allocationQuerySchema, cashflowQuerySchema } from '../validators/readApis.js';

export function createAnalyticsRouter({ dashboardController, authenticate }) {
  const router = Router();

  router.use(authenticate);

  router.get('/cashflow', validate(cashflowQuerySchema), dashboardController.getCashflow);
  router.get('/allocation', validate(allocationQuerySchema), dashboardController.getAllocation);

  return router;
}
