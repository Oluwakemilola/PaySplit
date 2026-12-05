import { NOTIFICATION_EVENTS } from '../config/constants.js';
import { Notification } from '../models/Notification.js';
import { logger as defaultLogger } from '../utils/logger.js';

function isEmailEnabledForEvent(user, event, mandatory) {
  if (mandatory) {
    return true;
  }
  const prefs = user?.notificationPreferences || {};
  switch (event) {
    case NOTIFICATION_EVENTS.SPLIT_EXECUTED:
    case NOTIFICATION_EVENTS.RULE_SKIPPED:
      return prefs.emailSplits !== false;
    case NOTIFICATION_EVENTS.DISBURSEMENT_RECEIPT:
      return prefs.emailReceipts !== false;
    case NOTIFICATION_EVENTS.UPCOMING_SPLIT:
      return prefs.emailReminders !== false;
    case NOTIFICATION_EVENTS.MONTHLY_SUMMARY:
      return prefs.emailMonthlySummary !== false;
    default:
      return true;
  }
}

/**
 * Responsibility: Create deduplicated in-app notifications and dispatch transactional emails via EmailProvider.
 * Inputs: User record, event type, unique refId, message text, optional emailTemplate, and mandatory flag.
 * Outputs: Notification result ({ notification, deduplicated, emailSent }).
 * Dependencies: models/Notification.js, providers/email/index.js, utils/logger.js.
 */
export function createNotificationService({
  NotificationModel = Notification,
  emailProvider,
  logger = defaultLogger
} = {}) {
  return {
    async notify({
      user,
      event,
      refId,
      title,
      message,
      emailTemplate = null,
      mandatory = false,
      meta = {}
    }) {
      const userId = user._id || user.id;
      const shouldSendEmail = Boolean(emailTemplate) && isEmailEnabledForEvent(user, event, mandatory);
      const channel = shouldSendEmail ? 'BOTH' : 'IN_APP';

      let notification;
      try {
        notification = await NotificationModel.create({
          userId,
          event,
          refId: String(refId),
          title,
          message,
          channel,
          meta
        });
      } catch (err) {
        // Unique (userId, event, refId) index prevents duplicate alerts under webhook/job replays.
        if (err?.code === 11000) {
          return { notification: null, deduplicated: true, emailSent: false };
        }
        throw err;
      }

      let emailSent = false;
      if (shouldSendEmail && emailProvider) {
        try {
          await emailProvider.send({
            to: user.email,
            subject: emailTemplate.subject,
            text: emailTemplate.text,
            html: emailTemplate.html
          });
          emailSent = true;
          await NotificationModel.updateOne(
            { _id: notification._id },
            { $set: { emailSentAt: new Date() } }
          );
        } catch (err) {
          logger.error(
            { err: { message: err.message }, userId: String(userId), event, refId: String(refId) },
            'Transactional email delivery failed'
          );
        }
      }

      return { notification, deduplicated: false, emailSent };
    }
  };
}
