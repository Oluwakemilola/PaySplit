import { parsePagination } from '../utils/pagination.js';
import { sendCreated, sendPaginated, sendSuccess } from '../utils/response.js';

function reqMeta(req) {
  return {
    ip: req.ip || null,
    userAgent: req.get('user-agent') || null,
    requestId: req.requestId || null
  };
}

export function createWalletController({ walletService }) {
  return {
    async create(req, res) {
      const wallet = await walletService.createWallet(req.user.id, req.validated.body, reqMeta(req));
      return sendCreated(res, { message: 'Wallet created', data: wallet });
    },

    async list(req, res) {
      const pagination = parsePagination(req.validated.query);
      const { items, total, page, limit } = await walletService.listWallets(req.user.id, pagination);
      return sendPaginated(res, { message: 'Wallets retrieved', data: items, page, limit, total });
    },

    async getById(req, res) {
      const wallet = await walletService.getWallet(req.user.id, req.validated.params.id);
      return sendSuccess(res, { message: 'Wallet retrieved', data: wallet });
    },

    async update(req, res) {
      const wallet = await walletService.updateWallet(
        req.user.id,
        req.validated.params.id,
        req.validated.body,
        reqMeta(req)
      );
      return sendSuccess(res, { message: 'Wallet updated', data: wallet });
    },

    async remove(req, res) {
      await walletService.deleteWallet(req.user.id, req.validated.params.id, reqMeta(req));
      return sendSuccess(res, { message: 'Wallet deleted', data: null });
    },

    async moveToSalary(req, res) {
      const result = await walletService.moveToSalary(
        req.user.id,
        req.validated.params.id,
        {
          amount: req.validated.body.amount,
          idempotencyKey: req.get('idempotency-key')?.trim()
        },
        reqMeta(req)
      );
      return sendSuccess(res, {
        message: 'Funds moved from wallet to salary account',
        data: result
      });
    }
  };
}
