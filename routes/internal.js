import { Router } from 'express';
import { ApiError } from '../utils/ApiError.js';
import { constantTimeEqual } from '../utils/crypto.js';
import { sendSuccess } from '../utils/response.js';

export function createInternalJobsRouter({ sweeperJob, env }) {
  const router = Router();

  router.post('/jobs/sweep', async (req, res, next) => {
    const providedSecret = req.get('x-jobs-secret');
    if (!providedSecret || !constantTimeEqual(providedSecret, env.JOBS_SECRET)) {
      return next(ApiError.unauthorized('Invalid jobs secret', 'UNAUTHORIZED'));
    }

    const isTest = env.NODE_ENV === 'test';
    const result = await sweeperJob.runSweep({
      pendingGraceMs: isTest ? 0 : 5_000,
      transferStaleMs: isTest ? 0 : 120_000
    });

    return sendSuccess(res, {
      message: result.acquired ? 'Sweep completed' : 'Sweep skipped (lock active)',
      data: result
    });
  });

  return router;
}
