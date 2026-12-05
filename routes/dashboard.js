import { Router } from 'express';
import { validate } from '../middlewares/validate.js';
import { dashboardQuerySchema } from '../validators/readApis.js';

export function createDashboardRouter({ dashboardController, authenticate }) {
  const router = Router();

  router.get('/', authenticate, validate(dashboardQuerySchema), dashboardController.getDashboard);

  return router;
}
