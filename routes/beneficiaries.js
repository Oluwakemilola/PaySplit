import { Router } from 'express';
import { requireEmailVerified } from '../middlewares/requireEmailVerified.js';
import { validate } from '../middlewares/validate.js';
import {
  beneficiaryIdParamSchema,
  createBeneficiarySchema,
  listBeneficiariesSchema,
  resolveAccountSchema,
  updateBeneficiarySchema
} from '../validators/beneficiary.js';

export function createBeneficiariesRouter({ beneficiaryController, authenticate }) {
  const router = Router();

  router.use(authenticate, requireEmailVerified);

  router.post('/resolve', validate(resolveAccountSchema), beneficiaryController.resolveAccount);
  router.post('/', validate(createBeneficiarySchema), beneficiaryController.create);
  router.get('/', validate(listBeneficiariesSchema), beneficiaryController.list);
  router.get('/:id', validate(beneficiaryIdParamSchema), beneficiaryController.getById);
  router.patch('/:id', validate(updateBeneficiarySchema), beneficiaryController.update);
  router.delete('/:id', validate(beneficiaryIdParamSchema), beneficiaryController.remove);

  return router;
}
