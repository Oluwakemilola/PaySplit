import { Router } from 'express';
import { ROLES } from '../config/constants.js';
import { requireRole } from '../middlewares/requireRole.js';
import { validate } from '../middlewares/validate.js';
import {
  createAdminPayinSchema,
  idParamSchema,
  listAdminPayinsSchema,
  listAdminSalaryTxSchema,
  listAdminUsersSchema,
  listReconciliationSchema,
  updateAdminMeSchema
} from '../validators/admin.js';

export function createAdminRouter({ adminController, authenticate, limiters }) {
  const router = Router();

  router.use(authenticate, requireRole(ROLES.ADMIN));

  router.get('/stats', adminController.getStats);
  router.get('/users', validate(listAdminUsersSchema), adminController.listUsers);
  router.get('/users/:id', validate(idParamSchema), adminController.getUserDetail);
  router.get(
    '/salary-transactions',
    validate(listAdminSalaryTxSchema),
    adminController.listSalaryTransactions
  );
  router.get(
    '/salary-transactions/:id',
    validate(idParamSchema),
    adminController.getSalaryTransactionDetail
  );
  router.post(
    '/payins',
    limiters.sensitive,
    validate(createAdminPayinSchema),
    adminController.initiatePayin
  );
  router.get('/payins', validate(listAdminPayinsSchema), adminController.listPayins);
  router.get('/payins/:id', validate(idParamSchema), adminController.getPayinDetail);
  router.get(
    '/reconciliation',
    validate(listReconciliationSchema),
    adminController.listReconciliation
  );
  router.patch('/me', validate(updateAdminMeSchema), adminController.updateMe);

  return router;
}
