import { sendSuccess } from '../utils/response.js';

export function createDashboardController({ dashboardService }) {
  return {
    async getDashboard(req, res) {
      const data = await dashboardService.getDashboard(req.user.id, req.validated.query || {});
      return sendSuccess(res, { message: 'Dashboard retrieved', data });
    },

    async getCashflow(req, res) {
      const data = await dashboardService.getCashflowAnalytics(
        req.user.id,
        req.validated.query || {}
      );
      return sendSuccess(res, { message: 'Cashflow analytics retrieved', data });
    },

    async getAllocation(req, res) {
      const data = await dashboardService.getAllocationAnalytics(
        req.user.id,
        req.validated.query || {}
      );
      return sendSuccess(res, { message: 'Allocation analytics retrieved', data });
    }
  };
}
