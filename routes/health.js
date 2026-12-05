import { Router } from 'express';
import { isDatabaseReady } from '../database/mongodb.js';
import { ApiError } from '../utils/ApiError.js';
import { sendSuccess } from '../utils/response.js';

export function createHealthRouter({ checkDatabaseReady = isDatabaseReady } = {}) {
  const router = Router();

  router.get('/health', (_req, res) => {
    return sendSuccess(res, {
      message: 'Service is healthy',
      data: {
        status: 'ok',
        uptimeSeconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString()
      }
    });
  });

  router.get('/ready', (_req, res, next) => {
    if (!checkDatabaseReady()) {
      return next(ApiError.serviceUnavailable('Database connection is not ready', 'NOT_READY'));
    }

    return sendSuccess(res, {
      message: 'Service is ready',
      data: {
        status: 'ready',
        database: 'connected',
        timestamp: new Date().toISOString()
      }
    });
  });

  return router;
}
