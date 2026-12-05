import { Router } from 'express';

export function createWebhooksRouter({ kycController, limiters }) {
  const router = Router();

  router.post('/kyc/:provider', limiters.webhook, kycController.handleWebhook);

  return router;
}
