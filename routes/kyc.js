import { Router } from 'express';
import { requireEmailVerified } from '../middlewares/requireEmailVerified.js';
import { validate } from '../middlewares/validate.js';
import {
  confirmIdentitySchema,
  submitIdentitySchema,
  submitLivenessSchema
} from '../validators/kyc.js';

export function createKycRouter({ kycController, authenticate, limiters }) {
  const router = Router();

  router.use(authenticate);

  router.get('/status', kycController.getStatus);
  router.post(
    '/identity',
    requireEmailVerified,
    limiters.sensitive,
    validate(submitIdentitySchema),
    kycController.submitIdentity
  );
  router.post(
    '/identity/confirm',
    requireEmailVerified,
    limiters.sensitive,
    validate(confirmIdentitySchema),
    kycController.confirmIdentity
  );
  router.post(
    '/liveness',
    requireEmailVerified,
    limiters.sensitive,
    validate(submitLivenessSchema),
    kycController.submitLiveness
  );

  return router;
}
