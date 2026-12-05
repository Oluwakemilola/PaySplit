import { sendCreated, sendSuccess } from '../utils/response.js';

function reqMeta(req) {
  return {
    ip: req.ip || null,
    userAgent: req.get('user-agent') || null,
    requestId: req.requestId || null
  };
}

export function createSalaryAccountController({ salaryAccountService }) {
  return {
    async provision(req, res) {
      const { account, created } = await salaryAccountService.provisionAccount(
        req.user.id,
        reqMeta(req)
      );
      if (created) {
        return sendCreated(res, {
          message: 'Salary collection account provisioned',
          data: account
        });
      }
      return sendSuccess(res, {
        message: 'Salary collection account retrieved',
        data: account
      });
    },

    async getAccount(req, res) {
      const account = await salaryAccountService.getAccount(req.user.id);
      return sendSuccess(res, {
        message: 'Salary collection account retrieved',
        data: account
      });
    }
  };
}
