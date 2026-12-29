import { sendSlackNotification, escapeSlackMrkdwn } from '../services/notifications.js';

const ERROR_PREVIEW_LENGTH = 200;

/**
 * @param {import('../services/notifications.js').NotificationEnv} env
 * @param {{
 *   resumeId: string;
 *   dryRun: boolean;
 *   results: Record<string, import('../services/resume-platform-sync/index.js').PlatformSyncOutcome>;
 * }} outcome
 * @returns {Promise<{ notified: boolean; reason?: string; waitTime?: number }>}
 */
export async function notifyResumeSyncOutcome(env, { resumeId, dryRun, results }) {
  const outcomes = Object.entries(results);
  const allSucceeded = outcomes.every(([, result]) => result.success);
  const lines = outcomes.map(([platform, result]) => {
    const detail = result.error
      ? ` ${escapeSlackMrkdwn(String(result.error).slice(0, ERROR_PREVIEW_LENGTH))}`
      : '';
    return `*${escapeSlackMrkdwn(platform)}*: ${result.success ? 'ok' : 'failed'}${detail}`;
  });
  const title = dryRun
    ? '👀 *Resume Sync Preview (Dry Run)*'
    : allSucceeded
      ? '✅ *Resume Sync Complete*'
      : '⚠️ *Resume Sync Completed With Issues*';

  const delivery = await sendSlackNotification(
    env,
    `${title}\n\n*Resume*: ${escapeSlackMrkdwn(resumeId)}\n*Platforms*:\n${lines.join('\n')}`
  );
  if (!delivery || delivery.sent) {
    return { notified: true };
  }
  if (delivery.reason === 'not_configured' || delivery.reason === 'disabled') {
    return { notified: false, reason: delivery.reason };
  }
  if (
    delivery.reason === 'rate_limited' &&
    typeof delivery.waitTime === 'number' &&
    delivery.waitTime > 0
  ) {
    return { notified: false, reason: 'rate_limited', waitTime: delivery.waitTime };
  }
  throw new Error(
    `Resume sync Slack notification failed (${delivery.reason || 'unknown'}): ${delivery.error || 'unknown error'}`
  );
}
