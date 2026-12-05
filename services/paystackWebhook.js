import mongoose from 'mongoose';
import {
  CURRENCY_NGN,
  NOTIFICATION_EVENTS,
  SALARY_PAYMENT_SOURCES,
  SALARY_PAYMENT_STATUSES,
  SPLIT_TRIGGER_TYPES
} from '../config/constants.js';
import { AdminPayinRun } from '../models/AdminPayinRun.js';
import { SalaryAccount } from '../models/SalaryAccount.js';
import { SalaryPayment } from '../models/SalaryPayment.js';
import { User } from '../models/User.js';
import { WebhookEvent } from '../models/WebhookEvent.js';
import { sha256Hex } from '../utils/crypto.js';
import { logger as defaultLogger } from '../utils/logger.js';
import { assertPositiveKobo, formatNGN } from '../utils/money.js';
import { salaryReceivedTemplate } from './emailTemplates/index.js';

/**
 * Responsibility: Deduplicate and process Paystack pay-in, transfer, and DVA webhooks atomically.
 * Inputs: Raw webhook bytes and parsed Paystack payload.
 * Outputs: Idempotent acknowledgement, SalaryPayment + pay-in journal creation, and split/transfer triggers.
 * Dependencies: models/*, providers/payment/index.js, services/ledger.js, services/execution.js, services/transfer.js.
 */
export function createPaystackWebhookService({
  WebhookEventModel = WebhookEvent,
  SalaryAccountModel = SalaryAccount,
  SalaryPaymentModel = SalaryPayment,
  AdminPayinRunModel = AdminPayinRun,
  UserModel = User,
  paymentProvider,
  ledgerService,
  executionService,
  transferService,
  notificationService,
  logger = defaultLogger
}) {
  async function processPayIn(parsed) {
    assertPositiveKobo(parsed.amount, 'payin.amount');

    let salaryAccount = null;
    if (parsed.metadata?.salaryAccountId) {
      salaryAccount = await SalaryAccountModel.findById(parsed.metadata.salaryAccountId).lean();
    }
    if (!salaryAccount && parsed.accountNumber) {
      salaryAccount = await SalaryAccountModel.findOne({ accountNumber: parsed.accountNumber }).lean();
    }
    if (!salaryAccount && parsed.customerCode) {
      salaryAccount = await SalaryAccountModel.findOne({
        providerCustomerCode: parsed.customerCode
      }).lean();
    }

    if (!salaryAccount) {
      return { handled: false, reason: 'SALARY_ACCOUNT_NOT_FOUND' };
    }

    const source =
      parsed.metadata?.source === SALARY_PAYMENT_SOURCES.ADMIN_TEST
        ? SALARY_PAYMENT_SOURCES.ADMIN_TEST
        : SALARY_PAYMENT_SOURCES.PROVIDER;

    let salaryPayment = null;
    let duplicatePayment = false;
    const session = await mongoose.startSession();

    try {
      await session.withTransaction(async () => {
        const existing = await SalaryPaymentModel.findOne({
          providerReference: parsed.providerReference
        }).session(session);
        if (existing) {
          salaryPayment = existing;
          duplicatePayment = true;
          return;
        }

        const [created] = await SalaryPaymentModel.create(
          [
            {
              userId: salaryAccount.userId,
              salaryAccountId: salaryAccount._id,
              provider: 'PAYSTACK',
              providerReference: parsed.providerReference,
              amount: parsed.amount,
              currency: parsed.currency || CURRENCY_NGN,
              status: SALARY_PAYMENT_STATUSES.RECEIVED,
              source,
              adminId: parsed.metadata?.adminId || null
            }
          ],
          { session }
        );
        salaryPayment = created;

        await ledgerService.postPayIn(
          {
            userId: salaryAccount.userId,
            salaryPaymentId: created._id,
            amount: parsed.amount,
            reference: `payin:${created._id}`,
            meta: { providerReference: parsed.providerReference, source }
          },
          session
        );
      });
    } finally {
      await session.endSession();
    }

    if (!duplicatePayment && notificationService) {
      const user = await UserModel.findById(salaryAccount.userId).lean();
      if (user) {
        const formattedAmount = formatNGN(parsed.amount);
        await notificationService.notify({
          user,
          event: NOTIFICATION_EVENTS.SALARY_RECEIVED,
          refId: `payin:${salaryPayment._id}`,
          title: `Salary received: ${formattedAmount}`,
          message: `Confirmed incoming payment of ${formattedAmount} to your salary account.`,
          emailTemplate: salaryReceivedTemplate({
            firstName: user.firstName,
            formattedAmount,
            reference: parsed.providerReference
          }),
          meta: { salaryPaymentId: String(salaryPayment._id), amount: parsed.amount }
        });
      }
    }

    const executionResult = await executionService.executeSalaryPayment(salaryPayment._id, {
      trigger: SPLIT_TRIGGER_TYPES.AUTO
    });

    const executionId = executionResult?.execution
      ? executionResult.execution._id || executionResult.execution.id
      : null;

    if (source === SALARY_PAYMENT_SOURCES.ADMIN_TEST) {
      const runFilter = parsed.metadata?.adminPayinRunId
        ? { _id: parsed.metadata.adminPayinRunId }
        : { providerReference: parsed.providerReference };
      await AdminPayinRunModel.updateOne(
        runFilter,
        {
          $set: {
            status: 'PROCESSED',
            salaryPaymentId: salaryPayment._id,
            executionId,
            confirmedAt: new Date()
          }
        }
      );
    }

    return {
      handled: true,
      duplicatePayment,
      salaryPaymentId: String(salaryPayment._id),
      executionId: executionId ? String(executionId) : null
    };
  }

  async function processEventRecord(eventRecord) {
    const parsed = paymentProvider.parseWebhook(eventRecord.payload);
    let outcome = { handled: false };

    try {
      if (parsed.kind === 'PAY_IN') {
        outcome = await processPayIn(parsed);
      } else if (parsed.kind === 'TRANSFER') {
        outcome = await transferService.handleTransferWebhook(parsed);
      } else if (parsed.kind === 'DVA_ASSIGN' && parsed.customerCode) {
        await SalaryAccountModel.updateOne(
          { providerCustomerCode: parsed.customerCode },
          {
            $set: {
              status: parsed.status,
              accountNumber: parsed.accountNumber || undefined,
              accountName: parsed.accountName || undefined,
              bankName: parsed.bankName || undefined,
              failureReason: parsed.reason || null
            }
          }
        );
        outcome = { handled: true, kind: 'DVA_ASSIGN' };
      }

      await WebhookEventModel.updateOne(
        { _id: eventRecord._id },
        { $set: { status: 'PROCESSED', processedAt: new Date(), errorMessage: null } }
      );
      return outcome;
    } catch (err) {
      await WebhookEventModel.updateOne(
        { _id: eventRecord._id },
        { $set: { status: 'FAILED', errorMessage: err.message } }
      );
      logger.error(
        { eventId: eventRecord.eventId, err: { message: err.message } },
        'Error processing Paystack webhook event'
      );
      throw err;
    }
  }

  return {
    processEventRecord,

    async handleIncoming({ rawBody, payload }) {
      const parsed = paymentProvider.parseWebhook(payload);
      const payloadHash = sha256Hex(rawBody);
      const eventId = parsed.eventId || `hash:${payloadHash}`;

      let eventRecord;
      try {
        eventRecord = await WebhookEventModel.create({
          provider: 'PAYSTACK',
          eventId,
          eventType: parsed.eventType || 'unknown',
          payloadHash,
          payload,
          status: 'RECEIVED'
        });
      } catch (err) {
        if (err?.code === 11000) {
          return { acknowledged: true, duplicate: true };
        }
        throw err;
      }

      const outcome = await processEventRecord(eventRecord);
      return { acknowledged: true, duplicate: false, outcome };
    }
  };
}
