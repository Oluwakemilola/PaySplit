import { Router } from 'express';
import { requireEmailVerified } from '../middlewares/requireEmailVerified.js';
import { requireKycApproved } from '../middlewares/requireKycApproved.js';

export function createSalaryAccountRouter({ salaryAccountController, authenticate, limiters }) {
  const router = Router();

  router.use(authenticate, requireEmailVerified);

  router.post('/', requireKycApproved, limiters.sensitive, salaryAccountController.provision);
  router.get('/', salaryAccountController.getAccount);

  return router;
}
