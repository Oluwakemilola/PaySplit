import { Router } from 'express';
import { createAuthController } from '../controllers/auth.js';
import { createMeController } from '../controllers/me.js';
import { createAuthenticateMiddleware } from '../middlewares/authenticate.js';
import { createEmailProvider } from '../providers/email/index.js';
import { createAuditService } from '../services/audit.js';
import { createAuthService } from '../services/auth.js';
import { createNotificationService } from '../services/notification.js';
import { createUserService } from '../services/user.js';
import { createAdminRouter } from './admin.js';
import { createAuthRouter } from './auth.js';
import { createHealthRouter } from './health.js';
import { createMeRouter } from './me.js';

export function createApiRouter({ env, checkDatabaseReady, limiters, providers = {} }) {
  const router = Router();

  const emailProvider = providers.emailProvider || createEmailProvider(env);
  const auditService = createAuditService();
  const notificationService = createNotificationService({ emailProvider });
  const authService = createAuthService({
    auditService,
    notificationService,
    emailProvider,
    env
  });
  const userService = createUserService({ auditService });

  const authenticate = createAuthenticateMiddleware({ env });
  const authController = createAuthController({ authService });
  const meController = createMeController({ userService });

  router.use(createHealthRouter({ checkDatabaseReady }));
  router.use('/auth', createAuthRouter({ authController, authenticate, limiters }));
  router.use('/me', createMeRouter({ meController, authenticate }));
  router.use('/admin', createAdminRouter({ authenticate }));

  return router;
}
