import { Router } from 'express';
import { requireEmailVerified } from '../middlewares/requireEmailVerified.js';
import { validate } from '../middlewares/validate.js';
import { listBanksSchema } from '../validators/beneficiary.js';

export function createBanksRouter({ beneficiaryController, authenticate }) {
  const router = Router();

  router.get('/', authenticate, requireEmailVerified, validate(listBanksSchema), beneficiaryController.listBanks);

  return router;
}
