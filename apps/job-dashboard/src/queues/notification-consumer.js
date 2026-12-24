/**
 * Notification Queue Consumer
 * Wave 2: Batch processing with priority handling
 */

import { NotificationService } from '../services/notifications.js';
import { NotificationEvent } from '../services/notifications/constants.js';
import {
  hasSuccessfulReceipt,
  saveDeliveryReceipt,
} from '../services/notifications/history-preferences.js';

/**
 * @typedef {{
 *   job: Record<string, unknown>;
 *   matchScore: number;
 *   requestId: string;
 *   [key: string]: unknown;
 * }} ApprovalNotificationPayload
 *
 * @typedef {{
 *   id: string;
 *   type: 'telegram' | 'email' | 'slack' | 'approval' | string;
 *   priority: string;
 *   payload: ApprovalNotificationPayload & Record<string, unknown>;
 *   createdAt?: number;
 *   attempts?: number;
 *   maxAttempts?: number;
 * }} ConsumerNotificationJob
 *
 * @typedef {{
 *   id?: string;
 *   body: ConsumerNotificationJob;
 *   attempts: number;
 *   ack(): void;
 *   retry(options?: { delaySeconds: number }): void;
 * }} QueueMessage
 *
 * @typedef {{
 *   queue?: string;
 *   messages: QueueMessage[];
 * }} ConsumerQueueBatch
 *
 * @typedef {{
 *   sent: boolean;
 *   reason?: string;
 *   waitTime?: number;
 *   results?: Record<string, { sent?: boolean; reason?: string; waitTime?: number }>;
 * }} DeliveryResult
 */

/** @type {Record<string, number>} */
const PRIORITY_ORDER = {
  critical: 0,
  high: 1,
  normal: 2,
  low: 3,
};

export default {
  /**
   * Queue consumer handler for notification batch processing
   * @param {ConsumerQueueBatch} batch
   * @param {import('../services/notifications.js').NotificationEnv} env
   * @param {unknown} [_ctx]
   */
  async queue(batch, env, _ctx) {
    const notificationService = new NotificationService(env);
    const results = {
      processed: 0,
      failed: 0,
      retries: 0,
    };

    // Sort messages by priority (critical first)
    const sortedMessages = batch.messages.sort((a, b) => {
      const priorityA = PRIORITY_ORDER[a.body.priority] ?? PRIORITY_ORDER.normal;
      const priorityB = PRIORITY_ORDER[b.body.priority] ?? PRIORITY_ORDER.normal;
      return priorityA - priorityB;
    });

    // Group by type for batch optimization
    const groupedByType = sortedMessages.reduce((acc, msg) => {
      const type = msg.body.type || 'slack';
      if (!acc[type]) acc[type] = [];
      acc[type].push(msg);
      return acc;
    }, /** @type {Record<string, QueueMessage[]>} */ ({}));

    // Process each type group
    for (const [, messages] of Object.entries(groupedByType)) {
      for (const message of messages) {
        try {
          const delivery = await processNotification(message.body, notificationService);
          const anyChannelFailed = Object.values(delivery.results || {}).some(
            (result) => result.sent === false && result.reason !== 'not_configured'
          );
          if (!delivery.sent || anyChannelFailed) {
            if (!delivery.sent && delivery.reason === 'disabled') {
              message.ack();
              results.processed++;
              continue;
            }
            const waitTime = Math.max(
              0,
              ...[delivery, ...Object.values(delivery.results || {})]
                .filter((result) => result.sent === false && result.reason !== 'not_configured')
                .map((result) => result.waitTime || 0)
            );
            if (waitTime > 0) {
              message.retry({ delaySeconds: Math.ceil(waitTime / 1000) });
            } else {
              message.retry();
            }
            results.failed++;
            results.retries++;
            continue;
          }
          message.ack();
          results.processed++;
        } catch (error) {
          console.error('Notification processing failed:', {
            jobId: message.body.id,
            error: error instanceof Error ? error.message : String(error),
            attempts: message.body.attempts,
          });

          // Retry logic handled by queue configuration
          // DLQ will receive after max_retries
          message.retry();
          results.failed++;
          results.retries++;
        }
      }
    }

    // Log batch processing results
    console.log('Notification batch processed:', {
      total: batch.messages.length,
      ...results,
      timestamp: new Date().toISOString(),
    });

    return results;
  },
};

/**
 * Process a single notification
 * @param {ConsumerNotificationJob} job
 * @param {NotificationService} service
 * @returns {Promise<DeliveryResult>}
 */
async function processNotification(job, service) {
  switch (job.type) {
    case 'slack':
    case 'telegram': {
      const isPublicPosting =
        typeof job.payload.postingId === 'string' &&
        job.id === `public-job:${job.payload.postingId}`;
      if (isPublicPosting && (await hasSuccessfulReceipt(service.env.JOB_DB, job.id))) {
        return { sent: true };
      }
      const delivery = await service.sendSlackNotification(job.payload);
      if (isPublicPosting) {
        await saveDeliveryReceipt(service.env.JOB_DB, {
          id: job.id,
          eventType: 'public_job',
          data: { postingId: job.payload.postingId },
          channels: ['slack'],
          status: delivery.sent ? 'success' : 'failed',
          results: { slack: delivery },
        });
      }
      return delivery;
    }
    case 'approval': {
      const isPublicPosting =
        typeof job.payload.postingId === 'string' &&
        job.id === `public-job:${job.payload.postingId}`;
      if (isPublicPosting && (await hasSuccessfulReceipt(service.env.JOB_DB, job.id))) {
        return { sent: true };
      }
      await service.ensurePreferencesLoaded();
      if (!service.isEnabled(NotificationEvent.APPROVAL_REQUIRED)) {
        return { sent: false, reason: 'disabled' };
      }
      const candidateChannels = service.getChannels(NotificationEvent.APPROVAL_REQUIRED);
      if (candidateChannels.length === 0) {
        return { sent: false, results: {} };
      }
      const requestId = job.payload.requestId;
      /** @type {string[]} */
      let pendingChannels = candidateChannels;
      if (service.env?.JOB_DB && requestId) {
        pendingChannels = [];
        for (const ch of candidateChannels) {
          if (
            await hasSuccessfulReceipt(service.env.JOB_DB, `approval-channel:${requestId}:${ch}`)
          ) {
            continue;
          }
          pendingChannels.push(ch);
        }
        if (pendingChannels.length === 0) {
          if (isPublicPosting && service.env?.JOB_DB) {
            await saveDeliveryReceipt(service.env.JOB_DB, {
              id: job.id,
              eventType: 'public_job',
              data: { postingId: job.payload.postingId },
              channels: candidateChannels,
              status: 'success',
              results: {},
            });
          }
          return { sent: true };
        }
      }
      const delivery = /** @type {DeliveryResult} */ (
        await service.sendApprovalRequest(job.payload.job, job.payload.matchScore, requestId, {
          channels: pendingChannels,
        })
      );
      if (service.env?.JOB_DB && requestId) {
        for (const [ch, chResult] of Object.entries(delivery.results || {})) {
          if (chResult?.sent !== true) continue;
          await saveDeliveryReceipt(service.env.JOB_DB, {
            id: `approval-channel:${requestId}:${ch}`,
            eventType: `approval_${ch}`,
            data: { requestId },
            channels: [ch],
            status: 'success',
            results: { [ch]: chResult },
          });
        }
      }
      if (isPublicPosting && service.env?.JOB_DB) {
        const anyChannelFailed = Object.values(delivery.results || {}).some(
          (result) => result?.sent === false && result?.reason !== 'not_configured'
        );
        await saveDeliveryReceipt(service.env.JOB_DB, {
          id: job.id,
          eventType: 'public_job',
          data: { postingId: job.payload.postingId },
          channels: pendingChannels,
          status: delivery.sent && !anyChannelFailed ? 'success' : 'failed',
          results: delivery.results || {},
        });
      }
      return delivery;
    }
    default:
      throw new Error(`Unknown notification type: ${job.type}`);
  }
}
