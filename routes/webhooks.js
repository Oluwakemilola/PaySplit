import { Router } from 'express';

export function createWebhooksRouter({
  paystackWebhookController,
  paystackSignatureMiddleware,
  limiters
}) {
  const router = Router();

  router.post(
    '/paystack',
    limiters.webhook,
    paystackSignatureMiddleware,
    paystackWebhookController.handle
  );

  return router;
}
