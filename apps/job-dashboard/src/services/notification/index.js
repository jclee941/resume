/**
 * Notification Service for Job Dashboard
 * Dual-channel support: Slack (Bot API / Incoming Webhook) + automation webhooks
 * Features: Approval gates, interactive buttons, notification history, preferences
 *
 * Compatibility re-export barrel; new callers should import from '../notifications.js'.
 */

import {
  NotificationService,
  NotificationEvent,
  NotificationChannel,
  sendSlackNotification,
  escapeSlackMrkdwn,
  formatSlackLink,
} from '../notifications.js';

export {
  NotificationService,
  NotificationEvent,
  NotificationChannel,
  sendSlackNotification,
  escapeSlackMrkdwn,
  formatSlackLink,
};

export default NotificationService;
