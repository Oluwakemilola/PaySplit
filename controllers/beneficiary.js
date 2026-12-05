import { parsePagination } from '../utils/pagination.js';
import { sendCreated, sendPaginated, sendSuccess } from '../utils/response.js';

function reqMeta(req) {
  return {
    ip: req.ip || null,
    userAgent: req.get('user-agent') || null,
    requestId: req.requestId || null
  };
}

export function createBeneficiaryController({ beneficiaryService }) {
  return {
    async listBanks(req, res) {
      const banks = await beneficiaryService.listBanks({
        country: req.validated.query?.country || 'nigeria'
      });
      return sendSuccess(res, { message: 'Banks retrieved', data: banks });
    },

    async resolveAccount(req, res) {
      const resolved = await beneficiaryService.resolveAccount(req.validated.body);
      return sendSuccess(res, { message: 'Account resolved', data: resolved });
    },

    async create(req, res) {
      const beneficiary = await beneficiaryService.createBeneficiary(
        req.user.id,
        req.validated.body,
        reqMeta(req)
      );
      return sendCreated(res, { message: 'Beneficiary created', data: beneficiary });
    },

    async list(req, res) {
      const pagination = parsePagination(req.validated.query);
      const { items, total, page, limit } = await beneficiaryService.listBeneficiaries(
        req.user.id,
        pagination
      );
      return sendPaginated(res, {
        message: 'Beneficiaries retrieved',
        data: items,
        page,
        limit,
        total
      });
    },

    async getById(req, res) {
      const beneficiary = await beneficiaryService.getBeneficiary(
        req.user.id,
        req.validated.params.id
      );
      return sendSuccess(res, { message: 'Beneficiary retrieved', data: beneficiary });
    },

    async update(req, res) {
      const beneficiary = await beneficiaryService.updateBeneficiary(
        req.user.id,
        req.validated.params.id,
        req.validated.body,
        reqMeta(req)
      );
      return sendSuccess(res, { message: 'Beneficiary updated', data: beneficiary });
    },

    async remove(req, res) {
      await beneficiaryService.deleteBeneficiary(
        req.user.id,
        req.validated.params.id,
        reqMeta(req)
      );
      return sendSuccess(res, { message: 'Beneficiary deleted', data: null });
    }
  };
}
