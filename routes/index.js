import { Router } from 'express';
import {
  DESTINATION_TYPES,
  EXECUTION_ITEM_STATUSES,
  TRANSFER_STATUSES
} from '../config/constants.js';
import { createAdminController } from '../controllers/admin.js';
import { createAuthController } from '../controllers/auth.js';
import { createBeneficiaryController } from '../controllers/beneficiary.js';
import { createDashboardController } from '../controllers/dashboard.js';
import { createKycController } from '../controllers/kyc.js';
import { createMeController } from '../controllers/me.js';
import { createNotificationsController } from '../controllers/notifications.js';
import { createPaystackWebhookController } from '../controllers/paystackWebhook.js';
import { createSalaryAccountController } from '../controllers/salaryAccount.js';
import { createSplitRuleController } from '../controllers/splitRule.js';
import { createSplitsController } from '../controllers/splits.js';
import { createTransactionsController } from '../controllers/transactions.js';
import { createWalletController } from '../controllers/wallet.js';
import { createAuthenticateMiddleware } from '../middlewares/authenticate.js';
import { createIdempotencyMiddleware } from '../middlewares/idempotency.js';
import { createWebhookSignatureMiddleware } from '../middlewares/webhookSignature.js';
import { ExecutionItem } from '../models/ExecutionItem.js';
import { Transfer } from '../models/Transfer.js';
import { createEmailProvider } from '../providers/email/index.js';
import { createPaymentProvider } from '../providers/payment/index.js';
import { createAdminService } from '../services/admin.js';
import { createAuditService } from '../services/audit.js';
import { createAuthService } from '../services/auth.js';
import { createBeneficiaryService } from '../services/beneficiary.js';
import { createDashboardService } from '../services/dashboard.js';
import { createDataExportService } from '../services/dataExport.js';
import { createExecutionService } from '../services/execution.js';
import { createKycService } from '../services/kyc.js';
import { createLedgerService } from '../services/ledger.js';
import { createNotificationService } from '../services/notification.js';
import { createPaystackWebhookService } from '../services/paystackWebhook.js';
import { createSalaryAccountService } from '../services/salaryAccount.js';
import { createSplitRuleService } from '../services/splitRule.js';
import { createTransactionService } from '../services/transaction.js';
import { createTransferService } from '../services/transfer.js';
import { createUserService } from '../services/user.js';
import { createWalletService } from '../services/wallet.js';
import { createSweeperJob } from '../jobs/sweeper.js';
import { createAdminRouter } from './admin.js';
import { createAnalyticsRouter } from './analytics.js';
import { createAuthRouter } from './auth.js';
import { createBanksRouter } from './banks.js';
import { createBeneficiariesRouter } from './beneficiaries.js';
import { createDashboardRouter } from './dashboard.js';
import { createHealthRouter } from './health.js';
import { createInternalJobsRouter } from './internal.js';
import { createKycRouter } from './kyc.js';
import { createMeRouter } from './me.js';
import { createNotificationsRouter } from './notifications.js';
import { createSalaryAccountRouter } from './salaryAccount.js';
import { createSplitRulesRouter } from './splitRules.js';
import { createSplitsRouter } from './splits.js';
import { createStatementsRouter } from './statements.js';
import { createTransactionsRouter } from './transactions.js';
import { createWalletsRouter } from './wallets.js';
import { createWebhooksRouter } from './webhooks.js';

export function createApiRouter({ env, checkDatabaseReady, limiters, providers = {} }) {
  const router = Router();

  const emailProvider = providers.emailProvider || createEmailProvider(env);
  const paymentProvider = providers.paymentProvider || createPaymentProvider(env);
  const customKycAdapters = providers.customKycAdapters || {};

  const auditService = createAuditService();
  const ledgerService = createLedgerService();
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
  const walletService = createWalletService({
    ledgerService,
    auditService,
    getWalletSummary: (userId, walletId) => ledgerService.getWalletSummary(userId, walletId),
    hasPendingWalletActivity: async (userId, walletId) =>
      Boolean(
        await ExecutionItem.exists({
          userId,
          destinationType: DESTINATION_TYPES.WALLET,
          destinationId: walletId,
          status: EXECUTION_ITEM_STATUSES.PENDING
        })
      )
  });
  const beneficiaryService = createBeneficiaryService({
    paymentProvider,
    auditService,
    env,
    getRecentTransfers: async (userId, beneficiaryId) =>
      Transfer.find({ userId, beneficiaryId }).sort({ createdAt: -1 }).limit(10).lean(),
    hasPendingBeneficiaryTransfers: async (userId, beneficiaryId) =>
      Boolean(
        await Transfer.exists({
          userId,
          beneficiaryId,
          status: {
            $in: [
              TRANSFER_STATUSES.PENDING,
              TRANSFER_STATUSES.PROCESSING,
              TRANSFER_STATUSES.UNCERTAIN
            ]
          }
        })
      )
  });
  const splitRuleService = createSplitRuleService({ auditService });
  const transferService = createTransferService({
    ledgerService,
    paymentProvider,
    notificationService,
    auditService,
    env
  });
  const executionService = createExecutionService({
    ledgerService,
    transferService,
    notificationService,
    auditService,
    env
  });
  const paystackWebhookService = createPaystackWebhookService({
    paymentProvider,
    ledgerService,
    executionService,
    transferService,
    notificationService
  });
  const transactionService = createTransactionService();
  const dashboardService = createDashboardService({
    ledgerService,
    transactionService
  });
  const dataExportService = createDataExportService({ transactionService });
  const adminService = createAdminService({
    ledgerService,
    paymentProvider,
    auditService
  });
  const sweeperJob = createSweeperJob({
    ledgerService,
    executionService,
    transferService,
    paystackWebhookService,
    notificationService,
    paymentProvider
  });

  const authenticate = createAuthenticateMiddleware({ env });
  const idempotency = createIdempotencyMiddleware();
  const paystackSignatureMiddleware = createWebhookSignatureMiddleware({
    verifySignature: (rawBody, headers) => paymentProvider.verifyWebhookSignature(rawBody, headers),
    providerName: 'Paystack'
  });

  const authController = createAuthController({ authService });
  const adminController = createAdminController({ adminService });
  const meController = createMeController({ userService, dataExportService });
  const kycController = createKycController({ kycService });
  const salaryAccountController = createSalaryAccountController({ salaryAccountService });
  const walletController = createWalletController({ walletService });
  const beneficiaryController = createBeneficiaryController({ beneficiaryService });
  const splitRuleController = createSplitRuleController({ splitRuleService });
  const splitsController = createSplitsController({ executionService, transferService });
  const paystackWebhookController = createPaystackWebhookController({ paystackWebhookService });
  const transactionsController = createTransactionsController({ transactionService });
  const dashboardController = createDashboardController({ dashboardService });
  const notificationsController = createNotificationsController({ notificationService });

  router.use(createHealthRouter({ checkDatabaseReady }));
  router.use('/auth', createAuthRouter({ authController, authenticate, limiters }));
  router.use('/me', createMeRouter({ meController, authenticate }));
  router.use('/kyc', createKycRouter({ kycController, authenticate, limiters }));
  router.use('/salary-account', createSalaryAccountRouter({ salaryAccountController, authenticate, limiters }));
  router.use(
    '/wallets',
    createWalletsRouter({ walletController, authenticate, idempotency, limiters })
  );
  router.use('/banks', createBanksRouter({ beneficiaryController, authenticate }));
  router.use('/beneficiaries', createBeneficiariesRouter({ beneficiaryController, authenticate }));
  router.use('/split-rules', createSplitRulesRouter({ splitRuleController, authenticate }));
  router.use(
    '/splits',
    createSplitsRouter({ splitsController, authenticate, idempotency, limiters })
  );
  router.use('/transactions', createTransactionsRouter({ transactionsController, authenticate }));
  router.use('/statements', createStatementsRouter({ transactionsController, authenticate }));
  router.use('/dashboard', createDashboardRouter({ dashboardController, authenticate }));
  router.use('/analytics', createAnalyticsRouter({ dashboardController, authenticate }));
  router.use('/notifications', createNotificationsRouter({ notificationsController, authenticate }));
  router.use(
    '/webhooks',
    createWebhooksRouter({
      kycController,
      paystackWebhookController,
      paystackSignatureMiddleware,
      limiters
    })
  );
  router.use('/admin', createAdminRouter({ adminController, authenticate, limiters }));
  router.use('/internal', createInternalJobsRouter({ sweeperJob, env }));

  return router;
}
