import mongoose from 'mongoose';
import {
  EXECUTION_ITEM_STATUSES,
  KYC_STATUSES,
  NOTIFICATION_EVENTS,
  SPLIT_EXECUTION_STATUSES,
  TERMINAL_TRANSFER_STATUSES,
  TRANSFER_STATUSES
} from '../config/constants.js';
import { Beneficiary } from '../models/Beneficiary.js';
import { ExecutionItem } from '../models/ExecutionItem.js';
import { SplitExecution } from '../models/SplitExecution.js';
import { Transfer } from '../models/Transfer.js';
import { User } from '../models/User.js';
import { ApiError } from '../utils/ApiError.js';
import { decryptSensitive } from '../utils/crypto.js';
import { logger as defaultLogger } from '../utils/logger.js';
import { formatNGN } from '../utils/money.js';
import {
  disbursementReceiptTemplate,
  transferFailedTemplate
} from './emailTemplates/index.js';

export function computeExecutionStatus(items = []) {
  if (items.some((item) => item.status === EXECUTION_ITEM_STATUSES.PENDING)) {
    return SPLIT_EXECUTION_STATUSES.PENDING;
  }

  const succeededCount = items.filter(
    (item) => item.status === EXECUTION_ITEM_STATUSES.SUCCESS
  ).length;
  const skippedOrFailedCount = items.filter(
    (item) =>
      item.status === EXECUTION_ITEM_STATUSES.SKIPPED ||
      item.status === EXECUTION_ITEM_STATUSES.FAILED
  ).length;

  if (succeededCount > 0 && skippedOrFailedCount === 0) {
    return SPLIT_EXECUTION_STATUSES.SUCCESSFUL;
  }
  if (succeededCount > 0 && skippedOrFailedCount > 0) {
    return SPLIT_EXECUTION_STATUSES.PARTIALLY_COMPLETED;
  }
  return SPLIT_EXECUTION_STATUSES.FAILED;
}

/**
 * Responsibility: Manage external payout Transfer state machine, verify-first dispatch, settlement, reversal, and retries.
 * Inputs: Transfer IDs, verified webhook payloads, user retry requests, and PaymentProvider/Ledger dependencies.
 * Outputs: Reconciled Transfer, ExecutionItem, SplitExecution, and balanced Ledger journals.
 * Dependencies: models/Transfer.js, models/ExecutionItem.js, models/SplitExecution.js, models/Beneficiary.js, services/ledger.js.
 */
export function createTransferService({
  TransferModel = Transfer,
  ExecutionItemModel = ExecutionItem,
  SplitExecutionModel = SplitExecution,
  BeneficiaryModel = Beneficiary,
  UserModel = User,
  ledgerService,
  paymentProvider,
  notificationService,
  auditService,
  env,
  logger = defaultLogger
}) {
  async function recomputeExecutionStatus(executionId, session = null) {
    const query = ExecutionItemModel.find({ executionId });
    const items = await (session ? query.session(session) : query).lean();
    const nextStatus = computeExecutionStatus(items);
    await SplitExecutionModel.updateOne(
      { _id: executionId },
      { $set: { status: nextStatus } },
      session ? { session } : undefined
    );
    return nextStatus;
  }

  async function ensureBeneficiaryRecipient(beneficiaryId) {
    const beneficiary = await BeneficiaryModel.findById(beneficiaryId).select('+accountNumberEncrypted');
    if (!beneficiary) {
      throw ApiError.notFound('Beneficiary not found for transfer', 'BENEFICIARY_NOT_FOUND');
    }
    if (beneficiary.providerRecipientCode) {
      return { recipientCode: beneficiary.providerRecipientCode, beneficiary };
    }

    const accountNumber = decryptSensitive(beneficiary.accountNumberEncrypted, env.ENCRYPTION_KEY);
    const created = await paymentProvider.createRecipient({
      name: beneficiary.accountName || beneficiary.name,
      accountNumber,
      bankCode: beneficiary.bankCode,
      currency: beneficiary.currency
    });

    await BeneficiaryModel.updateOne(
      { _id: beneficiary._id, providerRecipientCode: null },
      { $set: { providerRecipientCode: created.recipientCode } }
    );
    beneficiary.providerRecipientCode = created.recipientCode;
    return { recipientCode: created.recipientCode, beneficiary };
  }

  async function settleTransfer(transferId, { providerTransferCode = null } = {}) {
    let settledTransfer = null;
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const transfer = await TransferModel.findById(transferId).session(session);
        if (!transfer || TERMINAL_TRANSFER_STATUSES.includes(transfer.status)) {
          return;
        }

        await ledgerService.postPayoutSettle(
          {
            userId: transfer.userId,
            beneficiaryId: transfer.beneficiaryId,
            salaryPaymentId: transfer.salaryPaymentId,
            executionId: transfer.executionId,
            executionItemId: transfer.executionItemId,
            transferId: transfer._id,
            amount: transfer.amount
          },
          session
        );

        transfer.status = TRANSFER_STATUSES.SUCCESS;
        transfer.settledAt = new Date();
        if (providerTransferCode) {
          transfer.providerTransferCode = providerTransferCode;
        }
        await transfer.save({ session });

        await ExecutionItemModel.updateOne(
          { _id: transfer.executionItemId },
          { $set: { status: EXECUTION_ITEM_STATUSES.SUCCESS, reason: null } },
          { session }
        );

        await recomputeExecutionStatus(transfer.executionId, session);
        settledTransfer = transfer;
      });
    } finally {
      await session.endSession();
    }

    if (settledTransfer && notificationService) {
      const [user, beneficiary] = await Promise.all([
        UserModel.findById(settledTransfer.userId).lean(),
        BeneficiaryModel.findById(settledTransfer.beneficiaryId).lean()
      ]);
      if (user) {
        const formattedAmount = formatNGN(settledTransfer.amount);
        const beneficiaryName = beneficiary?.name || 'Beneficiary';
        await notificationService.notify({
          user,
          event: NOTIFICATION_EVENTS.DISBURSEMENT_RECEIPT,
          refId: `receipt:${settledTransfer._id}`,
          title: `Transfer sent to ${beneficiaryName}`,
          message: `Your transfer of ${formattedAmount} to ${beneficiaryName} succeeded (Ref: ${settledTransfer.reference}).`,
          emailTemplate: disbursementReceiptTemplate({
            firstName: user.firstName,
            beneficiaryName,
            formattedAmount,
            reference: settledTransfer.reference
          }),
          meta: {
            transferId: String(settledTransfer._id),
            reference: settledTransfer.reference,
            amount: settledTransfer.amount
          }
        });
      }
    }

    return settledTransfer;
  }

  async function failOrReverseTransfer(
    transferId,
    { status = TRANSFER_STATUSES.FAILED, reason = null, providerTransferCode = null } = {}
  ) {
    let reversedTransfer = null;
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const transfer = await TransferModel.findById(transferId).session(session);
        if (!transfer || TERMINAL_TRANSFER_STATUSES.includes(transfer.status)) {
          return;
        }

        await ledgerService.postPayoutReversal(
          {
            userId: transfer.userId,
            beneficiaryId: transfer.beneficiaryId,
            salaryPaymentId: transfer.salaryPaymentId,
            executionId: transfer.executionId,
            executionItemId: transfer.executionItemId,
            transferId: transfer._id,
            amount: transfer.amount
          },
          session
        );

        transfer.status =
          status === TRANSFER_STATUSES.REVERSED
            ? TRANSFER_STATUSES.REVERSED
            : TRANSFER_STATUSES.FAILED;
        transfer.reversedAt = new Date();
        transfer.failureReason = reason;
        if (providerTransferCode) {
          transfer.providerTransferCode = providerTransferCode;
        }
        await transfer.save({ session });

        await ExecutionItemModel.updateOne(
          { _id: transfer.executionItemId },
          {
            $set: {
              status: EXECUTION_ITEM_STATUSES.FAILED,
              reason: reason || 'Transfer failed at provider'
            }
          },
          { session }
        );

        await recomputeExecutionStatus(transfer.executionId, session);
        reversedTransfer = transfer;
      });
    } finally {
      await session.endSession();
    }

    if (reversedTransfer && notificationService) {
      const [user, beneficiary] = await Promise.all([
        UserModel.findById(reversedTransfer.userId).lean(),
        BeneficiaryModel.findById(reversedTransfer.beneficiaryId).lean()
      ]);
      if (user) {
        const formattedAmount = formatNGN(reversedTransfer.amount);
        const beneficiaryName = beneficiary?.name || 'Beneficiary';
        await notificationService.notify({
          user,
          event: NOTIFICATION_EVENTS.TRANSFER_FAILED,
          refId: `tr-fail:${reversedTransfer._id}`,
          title: `Transfer failed to ${beneficiaryName}`,
          message: `Transfer of ${formattedAmount} to ${beneficiaryName} failed and funds were returned to your collection balance.`,
          emailTemplate: transferFailedTemplate({
            firstName: user.firstName,
            beneficiaryName,
            formattedAmount,
            reason
          }),
          meta: {
            transferId: String(reversedTransfer._id),
            reference: reversedTransfer.reference,
            amount: reversedTransfer.amount
          }
        });
      }
    }

    return reversedTransfer;
  }

  async function applyVerifiedState(transfer, verified) {
    if (verified.status === TRANSFER_STATUSES.SUCCESS) {
      await settleTransfer(transfer._id, { providerTransferCode: verified.transferCode });
      return TransferModel.findById(transfer._id).lean();
    }
    if (
      verified.status === TRANSFER_STATUSES.FAILED ||
      verified.status === TRANSFER_STATUSES.REVERSED
    ) {
      await failOrReverseTransfer(transfer._id, {
        status: verified.status,
        reason: verified.reason,
        providerTransferCode: verified.transferCode
      });
      return TransferModel.findById(transfer._id).lean();
    }

    await TransferModel.updateOne(
      { _id: transfer._id, status: { $nin: TERMINAL_TRANSFER_STATUSES } },
      {
        $set: {
          status: TRANSFER_STATUSES.PROCESSING,
          providerTransferCode: verified.transferCode || transfer.providerTransferCode,
          providerRespondedAt: new Date()
        }
      }
    );
    return TransferModel.findById(transfer._id).lean();
  }

  async function dispatchTransfer(transferId) {
    const existing = await TransferModel.findById(transferId);
    if (
      !existing ||
      TERMINAL_TRANSFER_STATUSES.includes(existing.status) ||
      existing.status === TRANSFER_STATUSES.PROCESSING
    ) {
      return existing ? existing.toObject?.() || existing : null;
    }

    // Verify with the provider before sending so crashes or retries never create duplicate payouts.
    const verified = await paymentProvider.verifyTransfer(existing.reference);
    if (verified.uncertain) {
      await TransferModel.updateOne(
        { _id: existing._id, status: TRANSFER_STATUSES.PENDING },
        { $set: { status: TRANSFER_STATUSES.UNCERTAIN } }
      );
      return TransferModel.findById(existing._id).lean();
    }
    if (verified.found) {
      return applyVerifiedState(existing, verified);
    }

    const claimed = await TransferModel.findOneAndUpdate(
      {
        _id: existing._id,
        status: { $in: [TRANSFER_STATUSES.PENDING, TRANSFER_STATUSES.UNCERTAIN] }
      },
      { $set: { status: TRANSFER_STATUSES.PROCESSING } },
      { returnDocument: 'after' }
    );
    if (!claimed) {
      return TransferModel.findById(existing._id).lean();
    }

    let recipientCode;
    let beneficiary;
    try {
      ({ recipientCode, beneficiary } = await ensureBeneficiaryRecipient(claimed.beneficiaryId));
    } catch (err) {
      logger.error(
        { transferId: String(claimed._id), err: { message: err.message } },
        'Failed to resolve transfer recipient'
      );
      await TransferModel.updateOne(
        { _id: claimed._id },
        { $set: { status: TRANSFER_STATUSES.UNCERTAIN, failureReason: err.message } }
      );
      return TransferModel.findById(claimed._id).lean();
    }

    const result = await paymentProvider.initiateTransfer({
      amount: claimed.amount,
      recipientCode,
      reference: claimed.reference,
      reason: beneficiary.narration || `PaySplit transfer ${claimed.reference}`
    });

    if (result.status === TRANSFER_STATUSES.UNCERTAIN) {
      await TransferModel.updateOne(
        { _id: claimed._id },
        {
          $set: {
            status: TRANSFER_STATUSES.UNCERTAIN,
            failureReason: result.reason || 'Provider outcome uncertain'
          }
        }
      );
      return TransferModel.findById(claimed._id).lean();
    }

    if (result.status === TRANSFER_STATUSES.FAILED || result.status === TRANSFER_STATUSES.REVERSED) {
      await failOrReverseTransfer(claimed._id, {
        status: result.status,
        reason: result.reason,
        providerTransferCode: result.providerTransferCode
      });
      return TransferModel.findById(claimed._id).lean();
    }

    if (result.status === TRANSFER_STATUSES.SUCCESS) {
      await settleTransfer(claimed._id, {
        providerTransferCode: result.providerTransferCode
      });
      return TransferModel.findById(claimed._id).lean();
    }

    await TransferModel.updateOne(
      { _id: claimed._id },
      {
        $set: {
          status: TRANSFER_STATUSES.PROCESSING,
          providerTransferCode: result.providerTransferCode || null,
          providerRespondedAt: new Date()
        }
      }
    );
    return TransferModel.findById(claimed._id).lean();
  }

  async function handleTransferWebhook(parsed) {
    const transfer = await TransferModel.findOne({ reference: parsed.reference });
    if (!transfer) {
      return { processed: false, reason: 'TRANSFER_NOT_FOUND' };
    }

    if (TERMINAL_TRANSFER_STATUSES.includes(transfer.status)) {
      return { processed: true, ignored: true, status: transfer.status };
    }

    // Confirm with the provider directly instead of trusting an unverified webhook state blindly.
    const verified = await paymentProvider.verifyTransfer(transfer.reference);
    if (verified.found) {
      const updated = await applyVerifiedState(transfer, verified);
      return { processed: true, status: updated.status };
    }

    if (verified.uncertain) {
      await TransferModel.updateOne(
        { _id: transfer._id, status: { $nin: TERMINAL_TRANSFER_STATUSES } },
        { $set: { status: TRANSFER_STATUSES.UNCERTAIN } }
      );
      return { processed: false, status: TRANSFER_STATUSES.UNCERTAIN };
    }

    return { processed: false, reason: 'PROVIDER_RECORD_NOT_FOUND' };
  }

  async function retryItemTransfer(userId, itemId, reqMeta = {}) {
    const item = await ExecutionItemModel.findOne({ _id: itemId, userId });
    if (!item) {
      throw ApiError.notFound('Execution item not found', 'EXECUTION_ITEM_NOT_FOUND');
    }

    const user = await UserModel.findById(userId).lean();
    if (!user || user.kycStatus !== KYC_STATUSES.APPROVED) {
      throw ApiError.forbidden('Complete KYC verification before retrying transfers', 'KYC_NOT_APPROVED');
    }

    const latestTransfer = await TransferModel.findOne({ executionItemId: item._id }).sort({ attempt: -1 });
    if (!latestTransfer) {
      throw ApiError.unprocessable('This execution item has no transfer attempt to retry', 'NO_TRANSFER_FOUND');
    }

    if (latestTransfer.status !== TRANSFER_STATUSES.FAILED) {
      throw ApiError.conflict(
        `Transfer attempt ${latestTransfer.attempt} is currently ${latestTransfer.status} and cannot be retried`,
        'TRANSFER_RETRY_NOT_ALLOWED'
      );
    }

    const nextAttempt = latestTransfer.attempt + 1;
    const nextReference = `${String(item._id).toLowerCase()}-a${nextAttempt}`;
    let createdTransfer = null;

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const balances = await ledgerService.getUserAccountBalances(userId, session);
        if (balances.collectionBalance < item.requested) {
          throw ApiError.unprocessable(
            'Insufficient collection balance to retry this transfer',
            'INSUFFICIENT_FUNDS'
          );
        }

        const [created] = await TransferModel.create(
          [
            {
              userId,
              salaryPaymentId: latestTransfer.salaryPaymentId,
              executionId: latestTransfer.executionId,
              executionItemId: item._id,
              beneficiaryId: latestTransfer.beneficiaryId,
              attempt: nextAttempt,
              reference: nextReference,
              amount: item.requested,
              currency: item.currency || latestTransfer.currency,
              status: TRANSFER_STATUSES.PENDING
            }
          ],
          { session }
        );
        createdTransfer = created;

        await ledgerService.postPayoutHold(
          {
            userId,
            beneficiaryId: latestTransfer.beneficiaryId,
            salaryPaymentId: latestTransfer.salaryPaymentId,
            executionId: latestTransfer.executionId,
            executionItemId: item._id,
            transferId: created._id,
            amount: item.requested,
            reference: `hold:${item._id}:a${nextAttempt}`
          },
          session
        );

        await ExecutionItemModel.updateOne(
          { _id: item._id },
          { $set: { status: EXECUTION_ITEM_STATUSES.PENDING, reason: null } },
          { session }
        );
        await recomputeExecutionStatus(latestTransfer.executionId, session);
      });
    } finally {
      await session.endSession();
    }

    const dispatched = await dispatchTransfer(createdTransfer._id);

    await auditService.record({
      actorId: userId,
      role: user.role,
      action: 'TRANSFER_RETRY',
      entity: 'Transfer',
      entityId: createdTransfer._id,
      meta: { executionItemId: String(item._id), attempt: nextAttempt, reference: nextReference },
      ...reqMeta
    });

    return dispatched;
  }

  return {
    recomputeExecutionStatus,
    settleTransfer,
    failOrReverseTransfer,
    dispatchTransfer,
    handleTransferWebhook,
    retryItemTransfer
  };
}
