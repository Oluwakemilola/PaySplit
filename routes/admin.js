import { Router } from 'express';
import { ROLES } from '../config/constants.js';
import { requireRole } from '../middlewares/requireRole.js';
import { sendSuccess } from '../utils/response.js';

export function createAdminRouter({ authenticate }) {
  const router = Router();

  router.use(authenticate, requireRole(ROLES.ADMIN));

  router.get('/stats', (_req, res) => {
    return sendSuccess(res, {
      message: 'Admin stats endpoint active',
      data: {
        totalUsers: 0,
        verifiedUsers: 0,
        unverifiedUsers: 0,
        totalConfirmedSalaryKobo: 0
      }
    });
  });

  return router;
}
