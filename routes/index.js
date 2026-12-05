import { Router } from 'express';
import { createAuthController } from '../controllers/auth.js';
import { createKycController } from '../controllers/kyc.js';
import { createMeController } from '../controllers/me.js';
import { createSalaryAccountController } from '../controllers/salaryAccount.js';
import { createAuthenticateMiddleware } from '../middlewares/authenticate.js';
import { createEmailProvider } from '../providers/email/index.js';
import { createPaymentProvider } from '../providers/payment/index.js';
import { createAuditService } from '../services/audit.js';
import { createAuthService } from '../services/auth.js';
import { createKycService } from '../services/kyc.js';
import { createNotificationService } from '../services/notification.js';
import { createSalaryAccountService } from '../services/salaryAccount.js';
import { createUserService } from '../services/user.js';
import { createAdminRouter } from './admin.js';
import { createAuthRouter } from './auth.js';
import { createHealthRouter } from './health.js';
import { createKycRouter } from './kyc.js';
import { createMeRouter } from './me.js';
import { createSalaryAccountRouter } from './salaryAccount.js';
import { createWebhooksRouter } from './webhooks.js';

export function createApiRouter({ env, checkDatabaseReady, limiters, providers = {} }) {
  const router = Router();

  const emailProvider = providers.emailProvider || createEmailProvider(env);
  const paymentProvider = providers.paymentProvider || createPaymentProvider(env);
  const customKycAdapters = providers.customKycAdapters || {};

  const auditService = createAuditService();
  const notificationService = createNotificationService({ emailProvider });
  const authService = createAuthService({
    auditService,
    notificationService,
    emailProvider,
    env
  });
  const userService = createUserService({ auditService });
  const kycService = createKycService({
    auditService,
    notificationService,
    env,
    customKycAdapters
  });
  const salaryAccountService = createSalaryAccountService({
    paymentProvider,
    auditService
  });

  const authenticate = createAuthenticateMiddleware({ env });
  const authController = createAuthController({ authService });
  const meController = createMeController({ userService });
  const kycController = createKycController({ kycService });
  const salaryAccountController = createSalaryAccountController({ salaryAccountService });

  router.use(createHealthRouter({ checkDatabaseReady }));
  router.use('/auth', createAuthRouter({ authController, authenticate, limiters }));
  router.use('/me', createMeRouter({ meController, authenticate }));
  router.use('/kyc', createKycRouter({ kycController, authenticate, limiters }));
  router.use('/salary-account', createSalaryAccountRouter({ salaryAccountController, authenticate, limiters }));
  router.use('/webhooks', createWebhooksRouter({ kycController, limiters }));
  router.use('/admin', createAdminRouter({ authenticate }));

  return router;
}
