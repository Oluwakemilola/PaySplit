import mongoose from 'mongoose';
import {
  DESTINATION_TYPES,
  EXECUTION_ITEM_STATUSES,
  KYC_STATUSES,
  NOTIFICATION_EVENTS,
  SALARY_PAYMENT_STATUSES,
  SPLIT_RULE_STATUSES,
  SPLIT_TRIGGER_TYPES,
  TRANSFER_STATUSES,
  getTierLimits
} from '../config/constants.js';
import { Beneficiary } from '../models/Beneficiary.js';
import { ExecutionItem } from '../models/ExecutionItem.js';
import { SalaryPayment } from '../models/SalaryPayment.js';
import { SplitExecution } from '../models/SplitExecution.js';
import { SplitRule } from '../models/SplitRule.js';
import { Transfer } from '../models/Transfer.js';
import { User } from '../models/User.js';
import { Wallet } from '../models/Wallet.js';
import { ApiError } from '../utils/ApiError.js';
import { formatNGN } from '../utils/money.js';
import { splitExecutedTemplate } from './emailTemplates/index.js';
import { plan as planSplit } from './splitEngine.js';
import { computeExecutionStatus } from './transfer.js';

/**
 * Responsibility: Orchestrate atomic split execution planning, Transaction A ledger commits, Run Now, and history reads.
 * Inputs: SalaryPayment IDs, authenticated userId, trigger type, and pure splitEngine/ledger/transfer services.
 * Outputs: SplitExecution records with snapshotted ExecutionItems and dispatched Transfer references.
 * Dependencies: models/*, services/splitEngine.js, services/ledger.js, services/transfer.js, services/notification.js.
 */
export function createExecutionService({
  SalaryPaymentModel = SalaryPayment,
  SplitExecutionModel = SplitExecution,
  ExecutionItemModel = ExecutionItem,
  SplitRuleModel = SplitRule,
  WalletModel = Wallet,
  BeneficiaryModel = Beneficiary,
  TransferModel = Transfer,
  UserModel = User,
  ledgerService,
  transferService,
  notificationService,
  auditService,
  env
}) {
  async function loadPlanningInputs(userId) {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [user, rules, wallets, beneficiaries, recentTransfers] = await Promise.all([
      UserModel.findById(userId).lean(),
      SplitRuleModel.find({
        userId,
        status: SPLIT_RULE_STATUSES.ACTIVE,
        deletedAt: null
      })
        .sort({ priority: 1, createdAt: 1 })
        .lean(),
      WalletModel.find({ userId }).select('name deletedAt').lean(),
      BeneficiaryModel.find({ userId }).select('name deletedAt').lean(),
      TransferModel.find({
        userId,
        createdAt: { $gte: since },
        status: { $nin: [TRANSFER_STATUSES.FAILED, TRANSFER_STATUSES.REVERSED] }
      })
        .select('amount')
        .lean()
    ]);

    const walletMap = new Map(wallets.map((w) => [String(w._id), w]));
    const benMap = new Map(beneficiaries.map((b) => [String(b._id), b]));

    const enrichedRules = rules.map((rule) => {
      const dest =
        rule.destinationType === DESTINATION_TYPES.WALLET
          ? walletMap.get(String(rule.destinationId))
          : benMap.get(String(rule.destinationId));
      return {
        ...rule,
        destinationName: dest?.name || null,
        destinationActive: Boolean(dest && !dest.deletedAt)
      };
    });

    const recentOutflow = recentTransfers.reduce((sum, t) => sum + t.amount, 0);
    return { user, enrichedRules, recentOutflow };
  }

  async function executeSalaryPayment(salaryPaymentId, { trigger = SPLIT_TRIGGER_TYPES.AUTO } = {}) {
    // Atomic status transition ensures auto-split and Run Now never execute the same payment twice.
    const claimedPayment = await SalaryPaymentModel.findOneAndUpdate(
      { _id: salaryPaymentId, status: SALARY_PAYMENT_STATUSES.RECEIVED },
      { $set: { status: SALARY_PAYMENT_STATUSES.PROCESSING, blockedReason: null } },
      { returnDocument: 'after' }
    );

    if (!claimedPayment) {
      const existingExecution = await SplitExecutionModel.findOne({ salaryPaymentId }).lean();
      return { execution: existingExecution, alreadyClaimed: true, blocked: false };
    }

    const { user, enrichedRules, recentOutflow } = await loadPlanningInputs(claimedPayment.userId);

    if (!user || user.kycStatus !== KYC_STATUSES.APPROVED) {
      await SalaryPaymentModel.updateOne(
        { _id: claimedPayment._id },
        { $set: { status: SALARY_PAYMENT_STATUSES.RECEIVED, blockedReason: 'KYC_NOT_APPROVED' } }
      );
      if (user && notificationService) {
        await notificationService.notify({
          user,
          event: NOTIFICATION_EVENTS.RULE_SKIPPED,
          refId: `blocked-kyc:${claimedPayment._id}`,
          title: 'Salary split waiting on KYC approval',
          message: 'Your salary arrived, but splitting is paused until your KYC verification is approved.'
        });
      }
      return { execution: null, alreadyClaimed: false, blocked: true, reason: 'KYC_NOT_APPROVED' };
    }

    if (enrichedRules.length === 0) {
      await SalaryPaymentModel.updateOne(
        { _id: claimedPayment._id },
        { $set: { status: SALARY_PAYMENT_STATUSES.RECEIVED, blockedReason: 'NO_ACTIVE_RULES' } }
      );
      if (notificationService) {
        await notificationService.notify({
          user,
          event: NOTIFICATION_EVENTS.RULE_SKIPPED,
          refId: `blocked-rules:${claimedPayment._id}`,
          title: 'Salary received — no active split rules',
          message: 'Activate at least one split rule and use Run Now to split your received salary.'
        });
      }
      return { execution: null, alreadyClaimed: false, blocked: true, reason: 'NO_ACTIVE_RULES' };
    }

    const limits = getTierLimits(user.kycStatus, env);
    const planResult = planSplit({
      amount: claimedPayment.amount,
      rules: enrichedRules,
      limits,
      recentOutflow
    });

    let executionDoc = null;
    const pendingTransfers = [];
    const session = await mongoose.startSession();

    try {
      await session.withTransaction(async () => {
        const existingExec = await SplitExecutionModel.findOne({
          salaryPaymentId: claimedPayment._id
        }).session(session);
        if (existingExec) {
          executionDoc = existingExec;
          return;
        }

        const executionId = new mongoose.Types.ObjectId();
        const itemDocs = [];

        for (const planned of planResult.items) {
          const itemId = new mongoose.Types.ObjectId();
          let finalItemStatus = planned.status;

          if (planned.status === EXECUTION_ITEM_STATUSES.PLANNED) {
            if (planned.destinationType === DESTINATION_TYPES.WALLET) {
              await ledgerService.postWalletAllocation(
                {
                  userId: claimedPayment.userId,
                  walletId: new mongoose.Types.ObjectId(planned.destinationId),
                  salaryPaymentId: claimedPayment._id,
                  executionId,
                  executionItemId: itemId,
                  amount: planned.allocated,
                  reference: `alloc:${itemId}`
                },
                session
              );
              finalItemStatus = EXECUTION_ITEM_STATUSES.SUCCESS;
            } else {
              const transferId = new mongoose.Types.ObjectId();
              const transferRef = `${String(itemId).toLowerCase()}-a1`;

              await ledgerService.postPayoutHold(
                {
                  userId: claimedPayment.userId,
                  beneficiaryId: new mongoose.Types.ObjectId(planned.destinationId),
                  salaryPaymentId: claimedPayment._id,
                  executionId,
                  executionItemId: itemId,
                  transferId,
                  amount: planned.allocated,
                  reference: `hold:${itemId}`
                },
                session
              );

              const [createdTransfer] = await TransferModel.create(
                [
                  {
                    _id: transferId,
                    userId: claimedPayment.userId,
                    salaryPaymentId: claimedPayment._id,
                    executionId,
                    executionItemId: itemId,
                    beneficiaryId: new mongoose.Types.ObjectId(planned.destinationId),
                    attempt: 1,
                    reference: transferRef,
                    amount: planned.allocated,
                    currency: claimedPayment.currency,
                    status: TRANSFER_STATUSES.PENDING
                  }
                ],
                { session }
              );
              pendingTransfers.push(createdTransfer);
              finalItemStatus = EXECUTION_ITEM_STATUSES.PENDING;
            }
          }

          itemDocs.push({
            _id: itemId,
            executionId,
            userId: claimedPayment.userId,
            ruleId: new mongoose.Types.ObjectId(planned.ruleId),
            ruleName: planned.ruleName,
            destinationType: planned.destinationType,
            destinationId: new mongoose.Types.ObjectId(planned.destinationId),
            destinationName: planned.destinationName,
            allocationType: planned.allocationType,
            value: planned.value,
            priority: planned.priority,
            requested: planned.requested,
            allocated: planned.allocated,
            availableAtEvaluation: planned.availableAtEvaluation,
            status: finalItemStatus,
            reason: planned.reason
          });
        }

        const initialStatus = computeExecutionStatus(itemDocs);
        const [createdExec] = await SplitExecutionModel.create(
          [
            {
              _id: executionId,
              userId: claimedPayment.userId,
              salaryPaymentId: claimedPayment._id,
              trigger,
              salaryAmount: claimedPayment.amount,
              totalAllocated: planResult.totalAllocated,
              totalWalletAllocated: planResult.totalWalletAllocated,
              totalBeneficiaryAllocated: planResult.totalBeneficiaryAllocated,
              remainder: planResult.remainder,
              status: initialStatus,
              currency: claimedPayment.currency
            }
          ],
          { session }
        );
        executionDoc = createdExec;

        if (itemDocs.length > 0) {
          await ExecutionItemModel.create(itemDocs, { session, ordered: true });
        }

        await SalaryPaymentModel.updateOne(
          { _id: claimedPayment._id },
          {
            $set: {
              status: SALARY_PAYMENT_STATUSES.PROCESSED,
              processedAt: new Date(),
              blockedReason: null
            }
          },
          { session }
        );
      });
    } finally {
      await session.endSession();
    }

    // Dispatch external payouts strictly outside any DB transaction so network waits never hold Mongo locks.
    for (const transfer of pendingTransfers) {
      await transferService.dispatchTransfer(transfer._id);
    }

    const finalExecution = await SplitExecutionModel.findById(executionDoc._id).lean();
    const finalItems = await ExecutionItemModel.find({ executionId: executionDoc._id })
      .sort({ priority: 1, createdAt: 1 })
      .lean();

    if (notificationService) {
      await notificationService.notify({
        user,
        event: NOTIFICATION_EVENTS.SPLIT_EXECUTED,
        refId: `split:${finalExecution._id}`,
        title: `Salary split ${finalExecution.status.toLowerCase().replace(/_/g, ' ')}`,
        message: `Allocated ${formatNGN(finalExecution.totalAllocated)}; ${formatNGN(finalExecution.remainder)} remains in your collection account.`,
        emailTemplate: splitExecutedTemplate({
          firstName: user.firstName,
          status: finalExecution.status,
          formattedAllocated: formatNGN(finalExecution.totalAllocated),
          formattedRemainder: formatNGN(finalExecution.remainder)
        }),
        meta: { executionId: String(finalExecution._id), status: finalExecution.status }
      });

      const hasSkipped = finalItems.some((i) => i.status === EXECUTION_ITEM_STATUSES.SKIPPED);
      if (hasSkipped) {
        await notificationService.notify({
          user,
          event: NOTIFICATION_EVENTS.RULE_SKIPPED,
          refId: `skipped:${finalExecution._id}`,
          title: 'Some split rules were skipped',
          message: 'One or more active rules could not be fulfilled due to insufficient funds or tier limits.'
        });
      }
    }

    return {
      execution: { ...finalExecution, id: String(finalExecution._id), items: finalItems },
      alreadyClaimed: false,
      blocked: false
    };
  }

  async function previewRunNow(userId) {
    const user = await UserModel.findById(userId).lean();
    if (!user || user.kycStatus !== KYC_STATUSES.APPROVED) {
      throw ApiError.forbidden('Complete KYC verification to preview splits', 'KYC_NOT_APPROVED');
    }

    const receivedPayments = await SalaryPaymentModel.find({
      userId,
      status: SALARY_PAYMENT_STATUSES.RECEIVED
    })
      .sort({ createdAt: 1 })
      .lean();

    const { enrichedRules, recentOutflow } = await loadPlanningInputs(userId);
    const limits = getTierLimits(user.kycStatus, env);

    const previews = receivedPayments.map((payment) => ({
      salaryPaymentId: String(payment._id),
      amount: payment.amount,
      currency: payment.currency,
      plan: planSplit({
        amount: payment.amount,
        rules: enrichedRules,
        limits,
        recentOutflow
      })
    }));

    return { eligiblePaymentsCount: previews.length, previews };
  }

  async function confirmRunNow(userId, { salaryPaymentId } = {}, reqMeta = {}) {
    const user = await UserModel.findById(userId).lean();
    if (!user || user.kycStatus !== KYC_STATUSES.APPROVED) {
      throw ApiError.forbidden('Complete KYC verification before running a split', 'KYC_NOT_APPROVED');
    }

    const filter = { userId, status: SALARY_PAYMENT_STATUSES.RECEIVED };
    if (salaryPaymentId) {
      const target = await SalaryPaymentModel.findOne({ _id: salaryPaymentId, userId }).lean();
      if (!target) {
        throw ApiError.notFound('Salary payment not found', 'SALARY_PAYMENT_NOT_FOUND');
      }
      if (target.status !== SALARY_PAYMENT_STATUSES.RECEIVED) {
        const existingExec = await SplitExecutionModel.findOne({
          salaryPaymentId: target._id
        }).lean();
        return { executions: existingExec ? [existingExec] : [], alreadyProcessed: true };
      }
      filter._id = target._id;
    }

    const payments = await SalaryPaymentModel.find(filter).sort({ createdAt: 1 }).lean();
    if (payments.length === 0) {
      throw ApiError.unprocessable(
        'No unallocated salary payments are currently eligible for Run Now',
        'NO_ELIGIBLE_SALARY_PAYMENTS'
      );
    }

    const executions = [];
    for (const payment of payments) {
      const res = await executeSalaryPayment(payment._id, {
        trigger: SPLIT_TRIGGER_TYPES.MANUAL
      });
      if (res.blocked) {
        throw ApiError.unprocessable(
          `Split blocked: ${res.reason}`,
          res.reason || 'SPLIT_BLOCKED'
        );
      }
      if (res.execution) {
        executions.push(res.execution);
      }
    }

    await auditService.record({
      actorId: userId,
      role: user.role,
      action: 'SPLIT_RUN_NOW',
      entity: 'SplitExecution',
      entityId: executions[0]?._id || executions[0]?.id || null,
      meta: { executionCount: executions.length },
      ...reqMeta
    });

    return { executions, alreadyProcessed: false };
  }

  async function listExecutions(userId, { page, limit, skip }) {
    const filter = { userId };
    const [executions, total] = await Promise.all([
      SplitExecutionModel.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      SplitExecutionModel.countDocuments(filter)
    ]);

    return {
      items: executions.map((exec) => ({ ...exec, id: String(exec._id) })),
      total,
      page,
      limit
    };
  }

  async function getExecution(userId, executionId) {
    const execution = await SplitExecutionModel.findOne({ _id: executionId, userId }).lean();
    if (!execution) {
      throw ApiError.notFound('Split execution not found', 'SPLIT_EXECUTION_NOT_FOUND');
    }

    const [items, transfers] = await Promise.all([
      ExecutionItemModel.find({ executionId: execution._id, userId })
        .sort({ priority: 1, createdAt: 1 })
        .lean(),
      TransferModel.find({ executionId: execution._id, userId })
        .sort({ createdAt: 1 })
        .lean()
    ]);

    const transfersByItem = new Map();
    for (const tr of transfers) {
      const key = String(tr.executionItemId);
      if (!transfersByItem.has(key)) {
        transfersByItem.set(key, []);
      }
      transfersByItem.get(key).push({
        id: String(tr._id),
        attempt: tr.attempt,
        reference: tr.reference,
        status: tr.status,
        amount: tr.amount,
        failureReason: tr.failureReason,
        settledAt: tr.settledAt,
        reversedAt: tr.reversedAt
      });
    }

    return {
      ...execution,
      id: String(execution._id),
      items: items.map((item) => ({
        ...item,
        id: String(item._id),
        transfers: transfersByItem.get(String(item._id)) || []
      }))
    };
  }

  return {
    executeSalaryPayment,
    previewRunNow,
    confirmRunNow,
    listExecutions,
    getExecution
  };
}
