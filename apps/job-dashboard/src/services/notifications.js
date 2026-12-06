/**
 * Notification Service for Job Dashboard
 * Dual-channel support: Slack (Bot API / Incoming Webhook) + automation webhooks
 * Features: Approval gates, interactive buttons, notification history, preferences
 */

import { TokenBucketRateLimiter } from '@resume/shared/rate-limit';
import {
  createDefaultNotificationPreferences,
  NotificationChannel,
  NotificationEvent,
} from './notifications/constants.js';
import {
  checkRateLimit,
  hasSlackConfig,
  recordMessageSent,
  respondToSlackResponseUrl,
  sendSlackNotification as deliverSlackNotification,
  triggerAutomationWebhook,
} from './notifications/delivery.js';
import {
  notify,
  sendApprovalRequest,
  sendApplicationFailed,
  sendApplicationSuccess,
  sendCaptchaDetected,
  sendDailySummary,
  sendResumeSync,
} from './notifications/event-notifications.js';
import {
  determineStatus,
  escapeSlackMrkdwn,
  formatSlackLink,
  sanitizeData,
} from './notifications/formatters.js';
import {
  getNotificationHistory,
  loadPreferences,
  saveNotificationHistory,
  updatePreferences,
} from './notifications/history-preferences.js';
import {
  approveApplication,
  rejectApplication,
  viewApplicationDetails,
} from './notifications/application-actions.js';
import {
  handleApproveCommand,
  handleHelpCommand,
  handleRejectCommand,
  handleSlackCommand,
  handleSlackInteraction,
  handleStatusCommand,
} from './notifications/slack-commands.js';

export { NotificationEvent, NotificationChannel, escapeSlackMrkdwn, formatSlackLink };

/**
 * @typedef {{
 *   prepare(query: string): {
 *     bind(...values: unknown[]): {
 *       run(): Promise<{ meta?: { changes?: number } }>;
 *       all(): Promise<{ results?: unknown[] }>;
 *       first(): Promise<Record<string, unknown> | null>;
 *     };
 *   };
 * }} D1DatabaseLike
 */

/**
 * @typedef {{
 *   get(key: string, options?: { type?: string } | string): Promise<{ tokens?: number; lastRefill?: number; [key: string]: unknown } | null>;
 *   put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
 * }} KvNamespaceLike
 */

/**
 * @typedef {{
 *   channels?: string[];
 *   enabled?: boolean;
 * }} NotificationPreference
 */

/**
 * @typedef {Record<string, unknown> & {
 *   SLACK_WEBHOOK_URL?: string;
 *   SLACK_BOT_TOKEN?: string;
 *   SLACK_CHANNEL_ID?: string;
 *   SLACK_SIGNING_SECRET?: string;
 *   AUTOMATION_WEBHOOK_URL?: string;
 *   WEBHOOK_URL?: string;
 *   JOB_DB: D1DatabaseLike;
 *   SESSIONS: KvNamespaceLike;
 * }} NotificationEnv
 */

export class NotificationService {
  /**
   * @param {NotificationEnv} [env]
   */
  constructor(env) {
    /** @type {NotificationEnv} */
    this.env = /** @type {NotificationEnv} */ (env);
    /** @type {string | undefined} */
    this.slackWebhookUrl = env?.SLACK_WEBHOOK_URL;
    /** @type {string | undefined} */
    this.slackBotToken = env?.SLACK_BOT_TOKEN;
    /** @type {string | undefined} */
    this.slackChannelId = env?.SLACK_CHANNEL_ID;
    /** @type {string | undefined} */
    this.slackSigningSecret = env?.SLACK_SIGNING_SECRET;
    /** @type {string | undefined} */
    this.automationWebhookUrl = env?.AUTOMATION_WEBHOOK_URL || env?.WEBHOOK_URL;
    /** @type {TokenBucketRateLimiter} */
    this.rateLimiter = new TokenBucketRateLimiter(
      /** @type {import('@resume/shared/rate-limit/kv-token-bucket').TokenBucketEnv | undefined} */ (
        env
      ),
      {
        capacity: 20,
        refillRate: 20 / 60,
        keyPrefix: 'rate_limit:slack',
        ttlSeconds: 60,
      }
    );
    /** @type {Record<string, NotificationPreference> & Record<string, unknown>} */
    this.preferences = createDefaultNotificationPreferences();
    /** @type {boolean} */
    this._preferencesLoaded = false;
  }

  /**
   * @returns {Promise<boolean>}
   */
  async ensurePreferencesLoaded() {
    if (this._preferencesLoaded) return true;
    const loaded = await this.loadPreferences();
    if (loaded) {
      this._preferencesLoaded = true;
    }
    return loaded;
  }

  /**
   * @param {string} eventType
   * @returns {boolean}
   */
  isEnabled(eventType) {
    const preference = this.preferences[eventType];
    return preference?.enabled ?? true;
  }

  /**
   * @param {string} eventType
   * @returns {string[]}
   */
  getChannels(eventType) {
    const preference = this.preferences[eventType];
    const rawChannels = preference?.channels || [NotificationChannel.SLACK];
    const expanded = [
      ...new Set(
        rawChannels.flatMap((ch) => {
          if (ch === 'telegram') return [NotificationChannel.SLACK];
          if (ch === NotificationChannel.BOTH) {
            return [NotificationChannel.SLACK, NotificationChannel.WEBHOOK];
          }
          return [ch];
        })
      ),
    ];
    return expanded.filter((channel) => {
      if (channel === NotificationChannel.SLACK) {
        return hasSlackConfig(this);
      }
      if (channel === NotificationChannel.WEBHOOK) {
        return !!this.automationWebhookUrl;
      }
      return true;
    });
  }

  /**
   * @param {string | number} key
   * @returns {Promise<unknown>}
   */
  async checkRateLimit(key) {
    return checkRateLimit(this, key);
  }

  /**
   * @param {string | number} key
   * @returns {Promise<void>}
   */
  async recordMessageSent(key) {
    return recordMessageSent(this, key);
  }

  /**
   * @param {string} eventType
   * @param {Record<string, unknown>} data
   * @param {import('./notifications/event-notifications.js').NotifyOptions} [options]
   * @returns {Promise<unknown>}
   */
  async notify(eventType, data, options = {}) {
    return notify(this, eventType, data, options);
  }

  /**
   * @param {Record<string, unknown>} job
   * @param {number} matchScore
   * @param {string} applicationId
   * @param {import('./notifications/event-notifications.js').NotifyOptions} [options]
   * @returns {Promise<unknown>}
   */
  async sendApprovalRequest(job, matchScore, applicationId, options = {}) {
    return sendApprovalRequest(this, job, matchScore, applicationId, options);
  }

  /**
   * @param {Record<string, unknown>} job
   * @param {string} applicationId
   * @param {string} platform
   * @returns {Promise<unknown>}
   */
  async sendApplicationSuccess(job, applicationId, platform) {
    return sendApplicationSuccess(this, job, applicationId, platform);
  }

  /**
   * @param {Record<string, unknown>} job
   * @param {string} applicationId
   * @param {unknown} error
   * @param {string} platform
   * @returns {Promise<unknown>}
   */
  async sendApplicationFailed(job, applicationId, error, platform) {
    return sendApplicationFailed(this, job, applicationId, error, platform);
  }

  /**
   * @param {Record<string, unknown>} stats
   * @returns {Promise<unknown>}
   */
  async sendDailySummary(stats) {
    return sendDailySummary(this, stats);
  }

  /**
   * @param {Record<string, unknown>} job
   * @param {string} platform
   * @returns {Promise<unknown>}
   */
  async sendCaptchaDetected(job, platform) {
    return sendCaptchaDetected(this, job, platform);
  }

  /**
   * @param {string} platform
   * @param {string} resumeId
   * @param {boolean} [success]
   * @returns {Promise<unknown>}
   */
  async sendResumeSync(platform, resumeId, success = true) {
    return sendResumeSync(this, platform, resumeId, success);
  }

  /**
   * @param {Parameters<typeof deliverSlackNotification>[1]} data
   * @param {Parameters<typeof deliverSlackNotification>[2]} [options]
   * @returns {ReturnType<typeof deliverSlackNotification>}
   */
  async sendSlackNotification(data, options = {}) {
    return deliverSlackNotification(this, data, options);
  }

  /**
   * @param {string} event
   * @param {Record<string, unknown> | null | undefined} data
   * @returns {Promise<unknown>}
   */
  async triggerAutomationWebhook(event, data) {
    return triggerAutomationWebhook(this, event, data);
  }

  /**
   * @param {string} command
   * @param {string[]} args
   * @param {import('./notifications/slack-commands.js').SlackCommandPayload} [payload]
   * @returns {Promise<unknown>}
   */
  async handleSlackCommand(command, args, payload) {
    return handleSlackCommand(this, command, args, payload);
  }

  /**
   * @param {import('./notifications/slack-commands.js').SlackInteractionPayload} payload
   * @returns {Promise<unknown>}
   */
  async handleSlackInteraction(payload) {
    return handleSlackInteraction(this, payload);
  }

  /**
   * @param {import('./notifications/slack-commands.js').SlackCommandPayload} [payload]
   * @returns {Promise<unknown>}
   */
  async handleStatusCommand(payload) {
    return handleStatusCommand(this, payload);
  }

  /**
   * @param {import('./notifications/slack-commands.js').SlackCommandPayload | undefined} payload
   * @param {string[]} args
   * @returns {Promise<unknown>}
   */
  async handleApproveCommand(payload, args) {
    return handleApproveCommand(this, payload, args);
  }

  /**
   * @param {import('./notifications/slack-commands.js').SlackCommandPayload | undefined} payload
   * @param {string[]} args
   * @returns {Promise<unknown>}
   */
  async handleRejectCommand(payload, args) {
    return handleRejectCommand(this, payload, args);
  }

  /**
   * @param {import('./notifications/slack-commands.js').SlackCommandPayload} [payload]
   * @returns {Promise<unknown>}
   */
  async handleHelpCommand(payload) {
    return handleHelpCommand(this, payload);
  }

  /**
   * @param {string} applicationId
   * @returns {Promise<unknown>}
   */
  async approveApplication(applicationId) {
    return approveApplication(this, applicationId);
  }

  /**
   * @param {string} applicationId
   * @returns {Promise<unknown>}
   */
  async rejectApplication(applicationId) {
    return rejectApplication(this, applicationId);
  }

  /**
   * @param {string} applicationId
   * @returns {Promise<unknown>}
   */
  async viewApplicationDetails(applicationId) {
    return viewApplicationDetails(this, applicationId);
  }

  /**
   * @param {string | undefined} responseUrl
   * @param {Record<string, unknown>} payload
   * @returns {Promise<unknown>}
   */
  async respondToSlackResponseUrl(responseUrl, payload) {
    return respondToSlackResponseUrl(responseUrl, payload);
  }

  /**
   * @param {import('./notifications/history-preferences.js').NotificationHistoryRecord} record
   * @returns {Promise<unknown>}
   */
  async saveNotificationHistory(record) {
    return saveNotificationHistory(this, record);
  }

  /**
   * @param {Record<string, unknown>} [options]
   * @returns {Promise<unknown>}
   */
  async getNotificationHistory(options = {}) {
    return getNotificationHistory(this, options);
  }

  /**
   * @param {string} eventType
   * @param {Record<string, unknown>} preferences
   * @returns {Promise<unknown>}
   */
  async updatePreferences(eventType, preferences) {
    return updatePreferences(this, eventType, preferences);
  }

  /**
   * @returns {Promise<boolean>}
   */
  async loadPreferences() {
    return loadPreferences(this);
  }

  /**
   * @param {Record<string, unknown> | null | undefined} data
   * @returns {Record<string, unknown> | null | undefined}
   */
  sanitizeData(data) {
    return sanitizeData(data);
  }

  /**
   * @param {Record<string, { sent?: boolean } | null | undefined>} results
   * @returns {'failed' | 'partial' | 'success'}
   */
  determineStatus(results) {
    return determineStatus(results);
  }
}

/**
 * @param {NotificationEnv} env
 * @param {Parameters<typeof deliverSlackNotification>[1]} message
 * @param {Parameters<typeof deliverSlackNotification>[2]} [options]
 * @returns {ReturnType<typeof deliverSlackNotification>}
 */
export async function sendSlackNotification(env, message, options = {}) {
  return new NotificationService(env).sendSlackNotification(message, options);
}

export default NotificationService;
