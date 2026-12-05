import { parsePagination } from '../utils/pagination.js';
import { sendPaginated, sendSuccess } from '../utils/response.js';

export function createTransactionsController({ transactionService }) {
  return {
    async list(req, res) {
      const pagination = parsePagination(req.validated.query);
      const { items, total, page, limit } = await transactionService.listTransactions(
        req.user.id,
        req.validated.query,
        pagination
      );
      return sendPaginated(res, {
        message: 'Transactions retrieved',
        data: items,
        page,
        limit,
        total
      });
    },

    async getById(req, res) {
      const tx = await transactionService.getTransaction(req.user.id, req.validated.params.id);
      return sendSuccess(res, { message: 'Transaction retrieved', data: tx });
    },

    async getReceipt(req, res) {
      const receipt = await transactionService.getReceipt(req.user.id, req.validated.params.id);
      return sendSuccess(res, { message: 'Transaction receipt retrieved', data: receipt });
    },

    async getStatement(req, res) {
      const { csv, filename } = await transactionService.generateStatement(
        req.user.id,
        req.validated.query
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      return res.status(200).send(csv);
    }
  };
}
