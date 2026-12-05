import { Router } from 'express';
import { requireEmailVerified } from '../middlewares/requireEmailVerified.js';
import { requireKycApproved } from '../middlewares/requireKycApproved.js';
import { validate } from '../middlewares/validate.js';
import {
  createSplitRuleSchema,
  listSplitRulesSchema,
  splitRuleIdParamSchema,
  updateSplitRuleSchema
} from '../validators/splitRule.js';

export function createSplitRulesRouter({ splitRuleController, authenticate }) {
  const router = Router();

  router.use(authenticate, requireEmailVerified);

  router.post('/', validate(createSplitRuleSchema), splitRuleController.create);
  router.get('/', validate(listSplitRulesSchema), splitRuleController.list);
  router.get('/:id', validate(splitRuleIdParamSchema), splitRuleController.getById);
  router.patch('/:id', validate(updateSplitRuleSchema), splitRuleController.update);
  router.delete('/:id', validate(splitRuleIdParamSchema), splitRuleController.remove);
  router.post(
    '/:id/activate',
    requireKycApproved,
    validate(splitRuleIdParamSchema),
    splitRuleController.activate
  );
  router.post('/:id/pause', validate(splitRuleIdParamSchema), splitRuleController.pause);
  router.post(
    '/:id/resume',
    requireKycApproved,
    validate(splitRuleIdParamSchema),
    splitRuleController.resume
  );

  return router;
}
