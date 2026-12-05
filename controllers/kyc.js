import { sendSuccess } from '../utils/response.js';

function reqMeta(req) {
  return {
    ip: req.ip || null,
    userAgent: req.get('user-agent') || null,
    requestId: req.requestId || null
  };
}

export function createKycController({ kycService }) {
  return {
    async submitIdentity(req, res) {
      const record = await kycService.submitIdentity(
        {
          userId: req.user.id,
          idType: req.validated.body.idType,
          idNumber: req.validated.body.idNumber
        },
        reqMeta(req)
      );
      return sendSuccess(res, {
        message: 'Identity details submitted for verification',
        data: record
      });
    },

    async confirmIdentity(req, res) {
      const record = await kycService.confirmIdentity(
        {
          userId: req.user.id,
          code: req.validated.body.code
        },
        reqMeta(req)
      );
      return sendSuccess(res, {
        message: 'Identity confirmation processed',
        data: record
      });
    },

    async submitLiveness(req, res) {
      const record = await kycService.submitLiveness(
        {
          userId: req.user.id,
          image: req.validated.body.image
        },
        reqMeta(req)
      );
      return sendSuccess(res, {
        message: 'Liveness verification processed',
        data: record
      });
    },

    async getStatus(req, res) {
      const record = await kycService.getStatus(req.user.id);
      return sendSuccess(res, {
        message: 'KYC status retrieved',
        data: record
      });
    },

    async handleWebhook(req, res) {
      const result = await kycService.handleWebhook({
        providerName: req.params.provider,
        rawBody: req.rawBody,
        headers: req.headers,
        payload: req.body
      });
      return sendSuccess(res, {
        message: 'Webhook acknowledged',
        data: result
      });
    }
  };
}
