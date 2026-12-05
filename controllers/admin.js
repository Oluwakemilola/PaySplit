import { parsePagination } from '../utils/pagination.js';
import { sendCreated, sendPaginated, sendSuccess } from '../utils/response.js';

function reqMeta(req) {
  return {
    ip: req.ip || null,
    userAgent: req.get('user-agent') || null,
    requestId: req.requestId || null
  };
}

export function createAdminController({ adminService }) {
  return {
    async getStats(_req, res) {
      const stats = await adminService.getStats();
      return sendSuccess(res, { message: 'Platform statistics retrieved', data: stats });
    },

    async listUsers(req, res) {
      const pagination = parsePagination(req.validated.query);
      const { items, total, page, limit } = await adminService.listUsers({
        q: req.validated.query?.q,
        kycStatus: req.validated.query?.kycStatus,
        ...pagination
      });
      return sendPaginated(res, { message: 'Users retrieved', data: items, page, limit, total });
    },

    async getUserDetail(req, res) {
      const detail = await adminService.getUserDetail(req.validated.params.id);
      return sendSuccess(res, { message: 'User detail retrieved', data: detail });
    },

    async listSalaryTransactions(req, res) {
      const pagination = parsePagination(req.validated.query);
      const { items, total, page, limit } = await adminService.listSalaryTransactions({
        ...req.validated.query,
        ...pagination
      });
      return sendPaginated(res, {
        message: 'Salary transactions retrieved',
        data: items,
        page,
        limit,
        total
      });
    },

    async getSalaryTransactionDetail(req, res) {
      const detail = await adminService.getSalaryTransactionDetail(req.validated.params.id);
      return sendSuccess(res, { message: 'Salary transaction detail retrieved', data: detail });
    },

    async initiatePayin(req, res) {
      const run = await adminService.initiateAdminPayin(
        {
          adminId: req.user.id,
          targetUserId: req.validated.body.userId,
          amount: req.validated.body.amount
        },
        reqMeta(req)
      );
      return sendCreated(res, {
        message: 'Admin test pay-in initiated; awaiting provider webhook confirmation',
        data: run
      });
    },

    async listPayins(req, res) {
      const pagination = parsePagination(req.validated.query);
      const { items, total, page, limit } = await adminService.listAdminPayins({
        ...req.validated.query,
        ...pagination
      });
      return sendPaginated(res, {
        message: 'Admin pay-in runs retrieved',
        data: items,
        page,
        limit,
        total
      });
    },

    async getPayinDetail(req, res) {
      const detail = await adminService.getAdminPayinDetail(req.validated.params.id);
      return sendSuccess(res, { message: 'Admin pay-in run retrieved', data: detail });
    },

    async updateMe(req, res) {
      const admin = await adminService.updateAdminMe(req.user.id, req.validated.body, reqMeta(req));
      return sendSuccess(res, { message: 'Admin profile updated', data: admin });
    },

    async listReconciliation(req, res) {
      const pagination = parsePagination(req.validated.query);
      const { items, total, page, limit } = await adminService.listReconciliationIssues({
        status: req.validated.query?.status,
        ...pagination
      });
      return sendPaginated(res, {
        message: 'Reconciliation issues retrieved',
        data: items,
        page,
        limit,
        total
      });
    }
  };
}
