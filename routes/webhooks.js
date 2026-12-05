import { Router } from 'express';

export function createWebhooksRouter({
  kycController,
  paystackWebhookController,
  paystackSignatureMiddleware,
  limiters
}) {
  const router = Router();

  router.post('/kyc/:provider', limiters.webhook, kycController.handleWebhook);
  router.post(
    '/paystack',
    limiters.webhook,
    paystackSignatureMiddleware,
    paystackWebhookController.handle
  );

  return router;
}
