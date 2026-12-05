import { sendSuccess } from '../utils/response.js';

export function createPaystackWebhookController({ paystackWebhookService }) {
  return {
    async handle(req, res) {
      const result = await paystackWebhookService.handleIncoming({
        rawBody: req.rawBody,
        payload: req.body
      });
      return sendSuccess(res, { message: 'Webhook processed', data: result });
    }
  };
}
