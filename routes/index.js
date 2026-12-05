import { Router } from 'express';
import { createHealthRouter } from './health.js';

export function createApiRouter(deps = {}) {
  const router = Router();

  router.use(createHealthRouter({ checkDatabaseReady: deps.checkDatabaseReady }));

  return router;
}
