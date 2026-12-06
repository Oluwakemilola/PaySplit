import crypto from 'node:crypto';
import {
  JOURNAL_TYPES,
  KYC_STATUSES,
  LEDGER_ACCOUNT_TYPES,
  NOTIFICATION_EVENTS,
  ROLES,
  SALARY_PAYMENT_STATUSES,
  SPLIT_RULE_STATUSES,
  SPLIT_TRIGGER_TYPES,
  TRANSFER_STATUSES
} from '../config/constants.js';
import { JobLock } from '../models/JobLock.js';
import { Journal } from '../models/Journal.js';
import { LedgerAccount } from '../models/LedgerAccount.js';
import { ReconciliationIssue } from '../models/ReconciliationIssue.js';
import { SalaryPayment } from '../models/SalaryPayment.js';
import { SplitExecution } from '../models/SplitExecution.js';
import { SplitRule } from '../models/SplitRule.js';
import { Transfer } from '../models/Transfer.js';
import { User } from '../models/User.js';
import { WebhookEvent } from '../models/WebhookEvent.js';
import {
  monthlySummaryTemplate,
  upcomingSplitTemplate
} from '../services/emailTemplates/index.js';
import { getNextExpectedPayday } from '../utils/dates.js';
import { logger as defaultLogger } from '../utils/logger.js';
import { formatNGN } from '../utils/money.js';

const LOCK_NAME = 'paysplit-sweeper';

/**
 * Responsibility: Recover stuck webhooks/payments/transfers, reconcile ledger invariants, and dispatch periodic alerts.
 * Inputs: Optional sweep timing overrides and injected port/service dependencies.
 * Outputs: Sweep execution summary (lock status, recovered counts, reconciliation issues).
 * Dependencies: models/*, services/ledger.js, services/execution.js, services/transfer.js, providers/payment/index.js.
 */
export function createSweeperJob({
  JobLockModel = JobLock,
  WebhookEventModel = WebhookEvent,
  SalaryPaymentModel = SalaryPayment,
  SplitExecutionModel = SplitExecution,
  SplitRuleModel = SplitRule,
  TransferModel = Transfer,
  LedgerAccountModel = LedgerAccount,
  JournalModel = Journal,
  ReconciliationIssueModel = ReconciliationIssue,
  UserModel = User,
  ledgerService,
  executionService,
  transferService,
  paystackWebhookService,
  notificationService,
  paymentProvider,
  logger = defaultLogger
}) {
  async function acquireLock(ownerId, now, lockTtlMs) {
    const lockedUntil = new Date(now.getTime() + lockTtlMs);
    const acquired = await JobLockModel.findOneAndUpdate(
      { name: LOCK_NAME, lockedUntil: { $lte: now } },
      { $set: { ownerId, acquiredAt: now, lockedUntil } },
      { returnDocument: 'after' }
    );
    if (acquired) {
      return true;
    }

    try {
      await JobLockModel.create({
        name: LOCK_NAME,
        ownerId,
        acquiredAt: now,
        lockedUntil
      });
      return true;
    } catch (err) {
      if (err?.code === 11000) {
        return false;
      }
      throw err;
    }
  }

  async function releaseLock(ownerId) {
    await JobLockModel.updateOne(
      { name: LOCK_NAME, ownerId },
      { $set: { lockedUntil: new Date(0) } }
    );
  }

  async function recordIssue({ type, severity = 'CRITICAL', userId = null, entity, entityId, details }) {
    try {
      await ReconciliationIssueModel.findOneAndUpdate(
        { type, entityId: String(entityId), status: 'OPEN' },
        {
          $setOnInsert: {
            type,
            severity,
            userId,
            entity,
            entityId: String(entityId),
            details,
            status: 'OPEN',
            detectedAt: new Date()
          }
        },
        { upsert: true, returnDocument: 'after' }
      );
    } catch (err) {
      if (err?.code !== 11000) {
        throw err;
      }
    }
  }

  async function processPendingWebhooks(now) {
    const cutoff = new Date(now.getTime() - 15_000);
    const events = await WebhookEventModel.find({
      status: { $in: ['RECEIVED', 'FAILED'] },
      receivedAt: { $lte: cutoff }
    })
      .sort({ receivedAt: 1 })
      .limit(20);

    let processed = 0;
    for (const ev of events) {
      try {
        await paystackWebhookService.processEventRecord(ev);
        processed += 1;
      } catch (err) {
        logger.error({ eventId: ev.eventId, err: { message: err.message } }, 'Sweeper webhook retry failed');
      }
    }
    return processed;
  }

  async function redriveStuckPayments(now, processingStaleMs) {
    const staleProcessingCutoff = new Date(now.getTime() - processingStaleMs);
    const stuckProcessing = await SalaryPaymentModel.find({
      status: SALARY_PAYMENT_STATUSES.PROCESSING,
      updatedAt: { $lte: staleProcessingCutoff }
    }).limit(20);

    for (const payment of stuckProcessing) {
      const execExists = await SplitExecutionModel.exists({ salaryPaymentId: payment._id });
      if (execExists) {
        await SalaryPaymentModel.updateOne(
          { _id: payment._id, status: SALARY_PAYMENT_STATUSES.PROCESSING },
          { $set: { status: SALARY_PAYMENT_STATUSES.PROCESSED, processedAt: new Date() } }
        );
      } else {
        await SalaryPaymentModel.updateOne(
          { _id: payment._id, status: SALARY_PAYMENT_STATUSES.PROCESSING },
          { $set: { status: SALARY_PAYMENT_STATUSES.RECEIVED } }
        );
      }
    }

    const receivedPayments = await SalaryPaymentModel.find({
      status: SALARY_PAYMENT_STATUSES.RECEIVED
    })
      .sort({ createdAt: 1 })
      .limit(20)
      .lean();

    let executed = 0;
    for (const payment of receivedPayments) {
      const user = await UserModel.findById(payment.userId).select('kycStatus').lean();
      if (!user || user.kycStatus !== KYC_STATUSES.APPROVED) {
        continue;
      }
      const activeCount = await SplitRuleModel.countDocuments({
        userId: payment.userId,
        status: SPLIT_RULE_STATUSES.ACTIVE,
        deletedAt: null
      });
      if (activeCount === 0) {
        continue;
      }

      const res = await executionService.executeSalaryPayment(payment._id, {
        trigger: SPLIT_TRIGGER_TYPES.AUTO
      });
      if (!res.blocked && !res.alreadyClaimed) {
        executed += 1;
      }
    }
    return executed;
  }

  async function recoverTransfers(now, { pendingGraceMs, transferStaleMs }) {
    const pendingCutoff = new Date(now.getTime() - pendingGraceMs);
    const staleCutoff = new Date(now.getTime() - transferStaleMs);

    const pendingTransfers = await TransferModel.find({
      status: TRANSFER_STATUSES.PENDING,
      createdAt: { $lte: pendingCutoff }
    })
      .limit(25)
      .lean();

    let recovered = 0;
    for (const transfer of pendingTransfers) {
      await transferService.dispatchTransfer(transfer._id);
      recovered += 1;
    }

    const stuckTransfers = await TransferModel.find({
      status: { $in: [TRANSFER_STATUSES.PROCESSING, TRANSFER_STATUSES.UNCERTAIN] },
      updatedAt: { $lte: staleCutoff }
    })
      .limit(25)
      .lean();

    for (const transfer of stuckTransfers) {
      const verified = await paymentProvider.verifyTransfer(transfer.reference);
      if (verified.uncertain) {
        continue;
      }
      if (verified.found) {
        if (verified.status === TRANSFER_STATUSES.SUCCESS) {
          await transferService.settleTransfer(transfer._id, {
            providerTransferCode: verified.transferCode
          });
          recovered += 1;
        } else if (
          verified.status === TRANSFER_STATUSES.FAILED ||
          verified.status === TRANSFER_STATUSES.REVERSED
        ) {
          await transferService.failOrReverseTransfer(transfer._id, {
            status: verified.status,
            reason: verified.reason,
            providerTransferCode: verified.transferCode
          });
          recovered += 1;
        }
      } else if (transfer.status === TRANSFER_STATUSES.UNCERTAIN) {
        // Provider never recorded the timed-out attempt, so dispatchTransfer safely re-sends with same reference.
        await transferService.dispatchTransfer(transfer._id);
        recovered += 1;
      }
    }

    return recovered;
  }

  async function runReconciliation({ verifyProvider = true } = {}) {
    let issuesDetected = 0;

    // (a) Global double-entry invariant: total debits === total credits.
    const trial = await ledgerService.getGlobalTrialBalance();
    if (!trial.balanced) {
      await recordIssue({
        type: 'GLOBAL_TRIAL_BALANCE_MISMATCH',
        entity: 'Ledger',
        entityId: 'global',
        details: trial
      });
      issuesDetected += 1;
    }

    // (b) No negative user-owned ledger balances.
    const userAccounts = await LedgerAccountModel.find({
      type: {
        $in: [
          LEDGER_ACCOUNT_TYPES.USER_COLLECTION,
          LEDGER_ACCOUNT_TYPES.USER_WALLET,
          LEDGER_ACCOUNT_TYPES.USER_IN_FLIGHT
        ]
      }
    }).lean();

    for (const acc of userAccounts) {
      const summary = await ledgerService.summarizeAccount(acc._id);
      if (summary.balance < 0) {
        await recordIssue({
          type: 'NEGATIVE_USER_BALANCE',
          userId: acc.ownerId,
          entity: 'LedgerAccount',
          entityId: acc._id,
          details: { type: acc.type, walletId: acc.walletId, balance: summary.balance }
        });
        issuesDetected += 1;
      }
    }

    // (c) Every SUCCESS transfer has a settle journal and matches provider truth.
    const successTransfers = await TransferModel.find({ status: TRANSFER_STATUSES.SUCCESS })
      .sort({ settledAt: -1 })
      .limit(50)
      .lean();

    for (const tr of successTransfers) {
      const settleJournal = await JournalModel.findOne({
        transferId: tr._id,
        type: JOURNAL_TYPES.PAYOUT_SETTLE
      }).lean();

      if (!settleJournal) {
        await recordIssue({
          type: 'MISSING_SETTLE_JOURNAL',
          userId: tr.userId,
          entity: 'Transfer',
          entityId: tr._id,
          details: { reference: tr.reference, amount: tr.amount }
        });
        issuesDetected += 1;
      }

      if (verifyProvider && typeof paymentProvider?.verifyTransfer === 'function') {
        const verified = await paymentProvider.verifyTransfer(tr.reference);
        if (!verified.uncertain && (!verified.found || verified.status !== TRANSFER_STATUSES.SUCCESS)) {
          await recordIssue({
            type: 'PROVIDER_TRANSFER_MISMATCH',
            userId: tr.userId,
            entity: 'Transfer',
            entityId: tr._id,
            details: { reference: tr.reference, localStatus: tr.status, providerStatus: verified.status || 'NOT_FOUND' }
          });
          issuesDetected += 1;
        }
      }
    }

    // (d) Every PROCESSED payment has a SplitExecution whose allocated + remainder === amount.
    const processedPayments = await SalaryPaymentModel.find({
      status: SALARY_PAYMENT_STATUSES.PROCESSED
    })
      .sort({ processedAt: -1 })
      .limit(50)
      .lean();

    for (const payment of processedPayments) {
      const execution = await SplitExecutionModel.findOne({ salaryPaymentId: payment._id }).lean();
      if (
        !execution ||
        execution.salaryAmount !== payment.amount ||
        execution.totalAllocated + execution.remainder !== payment.amount
      ) {
        await recordIssue({
          type: 'PAYMENT_ALLOCATION_MISMATCH',
          userId: payment.userId,
          entity: 'SalaryPayment',
          entityId: payment._id,
          details: {
            paymentAmount: payment.amount,
            executionExists: Boolean(execution),
            totalAllocated: execution?.totalAllocated ?? null,
            remainder: execution?.remainder ?? null
          }
        });
        issuesDetected += 1;
      }
    }

    return issuesDetected;
  }

  async function sendPeriodicNotifications(now) {
    if (!notificationService) {
      return { remindersSent: 0, summariesSent: 0 };
    }

    const users = await UserModel.find({
      role: ROLES.USER,
      emailVerified: true,
      kycStatus: KYC_STATUSES.APPROVED
    }).lean();

    let remindersSent = 0;
    let summariesSent = 0;
    const currentMonthKey = now.toISOString().slice(0, 7);
    const prevMonthDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const prevMonthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0, 23, 59, 59, 999));
    const prevMonthKey = prevMonthDate.toISOString().slice(0, 7);

    for (const user of users) {
      if (user.expectedPayday) {
        const expectedDate = getNextExpectedPayday(user.expectedPayday, now);
        if (expectedDate) {
          const diffDays = Math.floor((new Date(`${expectedDate}T00:00:00Z`) - now) / 86_400_000);
          if (diffDays >= 0 && diffDays <= 3) {
            const activeRulesCount = await SplitRuleModel.countDocuments({
              userId: user._id,
              status: SPLIT_RULE_STATUSES.ACTIVE,
              deletedAt: null
            });
            if (activeRulesCount > 0) {
              const res = await notificationService.notify({
                user,
                event: NOTIFICATION_EVENTS.UPCOMING_SPLIT,
                refId: `upcoming:${currentMonthKey}`,
                title: `Upcoming expected salary split on ${expectedDate}`,
                message: `You have ${activeRulesCount} active split rule(s) ready for ${expectedDate}.`,
                emailTemplate: upcomingSplitTemplate({
                  firstName: user.firstName,
                  expectedDate,
                  activeRulesCount
                })
              });
              if (!res.deduplicated) remindersSent += 1;
            }
          }
        }
      }

      if (now.getUTCDate() <= 3) {
        const journals = await JournalModel.find({
          userId: user._id,
          createdAt: { $gte: prevMonthDate, $lte: prevMonthEnd }
        }).lean();

        if (journals.length > 0) {
          let salary = 0;
          let allocated = 0;
          for (const j of journals) {
            if (j.type === JOURNAL_TYPES.PAY_IN) salary += j.amount;
            if (j.type === JOURNAL_TYPES.WALLET_ALLOCATION || j.type === JOURNAL_TYPES.PAYOUT_SETTLE) {
              allocated += j.amount;
            }
          }
          const balances = await ledgerService.getUserAccountBalances(user._id);
          const res = await notificationService.notify({
            user,
            event: NOTIFICATION_EVENTS.MONTHLY_SUMMARY,
            refId: `summary:${prevMonthKey}`,
            title: `Monthly summary for ${prevMonthKey}`,
            message: `Received ${formatNGN(salary)}; allocated ${formatNGN(allocated)}.`,
            emailTemplate: monthlySummaryTemplate({
              firstName: user.firstName,
              monthLabel: prevMonthKey,
              formattedSalary: formatNGN(salary),
              formattedAllocated: formatNGN(allocated),
              formattedRemainder: formatNGN(balances.collectionBalance)
            })
          });
          if (!res.deduplicated) summariesSent += 1;
        }
      }
    }

    return { remindersSent, summariesSent };
  }

  return {
    runReconciliation,

    async runSweep({
      now = new Date(),
      pendingGraceMs = 5_000,
      transferStaleMs = 2 * 60 * 1000,
      processingStaleMs = 5 * 60 * 1000,
      lockTtlMs = 5 * 60 * 1000,
      verifyProviderOnReconcile = false
    } = {}) {
      const ownerId = crypto.randomUUID();
      const acquired = await acquireLock(ownerId, now, lockTtlMs);
      if (!acquired) {
        return { acquired: false, skipped: true };
      }

      try {
        const webhooksProcessed = await processPendingWebhooks(now);
        const paymentsExecuted = await redriveStuckPayments(now, processingStaleMs);
        const transfersRecovered = await recoverTransfers(now, { pendingGraceMs, transferStaleMs });
        const reconciliationIssues = await runReconciliation({
          verifyProvider: verifyProviderOnReconcile
        });
        const periodic = await sendPeriodicNotifications(now);

        return {
          acquired: true,
          skipped: false,
          webhooksProcessed,
          paymentsExecuted,
          transfersRecovered,
          reconciliationIssues,
          ...periodic
        };
      } finally {
        await releaseLock(ownerId).catch((err) => {
          logger.error({ err: { message: err.message } }, 'Failed to release sweeper lock');
        });
      }
    }
  };
}
