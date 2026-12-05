import { parsePagination } from '../utils/pagination.js';
import { sendCreated, sendPaginated, sendSuccess } from '../utils/response.js';

function reqMeta(req) {
  return {
    ip: req.ip || null,
    userAgent: req.get('user-agent') || null,
    requestId: req.requestId || null
  };
}

export function createSplitRuleController({ splitRuleService }) {
  return {
    async create(req, res) {
      const result = await splitRuleService.createRule(req.user.id, req.validated.body, reqMeta(req));
      return sendCreated(res, { message: 'Split rule created as draft', data: result });
    },

    async list(req, res) {
      const pagination = parsePagination(req.validated.query);
      const { items, total, page, limit } = await splitRuleService.listRules(req.user.id, {
        status: req.validated.query?.status,
        ...pagination
      });
      return sendPaginated(res, {
        message: 'Split rules retrieved',
        data: items,
        page,
        limit,
        total
      });
    },

    async getById(req, res) {
      const rule = await splitRuleService.getRule(req.user.id, req.validated.params.id);
      return sendSuccess(res, { message: 'Split rule retrieved', data: rule });
    },

    async update(req, res) {
      const result = await splitRuleService.updateRule(
        req.user.id,
        req.validated.params.id,
        req.validated.body,
        reqMeta(req)
      );
      return sendSuccess(res, { message: 'Split rule updated', data: result });
    },

    async activate(req, res) {
      const result = await splitRuleService.activateRule(
        req.user.id,
        req.validated.params.id,
        reqMeta(req)
      );
      return sendSuccess(res, { message: 'Split rule activated', data: result });
    },

    async pause(req, res) {
      const rule = await splitRuleService.pauseRule(
        req.user.id,
        req.validated.params.id,
        reqMeta(req)
      );
      return sendSuccess(res, { message: 'Split rule paused', data: rule });
    },

    async resume(req, res) {
      const result = await splitRuleService.resumeRule(
        req.user.id,
        req.validated.params.id,
        reqMeta(req)
      );
      return sendSuccess(res, { message: 'Split rule resumed', data: result });
    },

    async remove(req, res) {
      await splitRuleService.deleteRule(req.user.id, req.validated.params.id, reqMeta(req));
      return sendSuccess(res, { message: 'Split rule deleted', data: null });
    }
  };
}
