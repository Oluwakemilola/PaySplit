import { parsePagination } from '../utils/pagination.js';
import { sendPaginated, sendSuccess } from '../utils/response.js';

function reqMeta(req) {
  return {
    ip: req.ip || null,
    userAgent: req.get('user-agent') || null,
    requestId: req.requestId || null
  };
}

export function createSplitsController({ executionService, transferService }) {
  return {
    async list(req, res) {
      const pagination = parsePagination(req.validated.query);
      const { items, total, page, limit } = await executionService.listExecutions(
        req.user.id,
        pagination
      );
      return sendPaginated(res, {
        message: 'Split executions retrieved',
        data: items,
        page,
        limit,
        total
      });
    },

    async getById(req, res) {
      const execution = await executionService.getExecution(req.user.id, req.validated.params.id);
      return sendSuccess(res, { message: 'Split execution retrieved', data: execution });
    },

    async previewRunNow(req, res) {
      const preview = await executionService.previewRunNow(req.user.id);
      return sendSuccess(res, { message: 'Run Now preview generated', data: preview });
    },

    async confirmRunNow(req, res) {
      const result = await executionService.confirmRunNow(
        req.user.id,
        req.validated.body,
        reqMeta(req)
      );
      return sendSuccess(res, { message: 'Split execution completed', data: result });
    },

    async retryItem(req, res) {
      const transfer = await transferService.retryItemTransfer(
        req.user.id,
        req.validated.params.itemId,
        reqMeta(req)
      );
      return sendSuccess(res, { message: 'Transfer retry processed', data: transfer });
    }
  };
}
