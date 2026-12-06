import { escapeSlackMrkdwn, sendSlackNotification } from '../../services/notifications.js';

/**
 * Send the crawl summary notification.
 *
 * @param {import('../../services/notifications.js').NotificationEnv} env
 * @param {string[]} platforms
 * @param {{totalJobs: number}} results
 * @param {Array<{ company?: string, position?: string, matchScore?: number }>} matchedJobs
 * @returns {Promise<{notified: boolean, reason?: string}>}
 */
export async function notifyJobCrawlingResults(env, platforms, results, matchedJobs) {
  const topJobs =
    matchedJobs
      .slice(0, 5)
      .map(
        (j) =>
          `  • ${escapeSlackMrkdwn(j.company)} - ${escapeSlackMrkdwn(j.position)} (${j.matchScore}%)`
      )
      .join('\n') || 'None';

  const delivery = await sendSlackNotification(
    env,
    '🔍 *Job Search Results*\n\n' +
      `*Platforms*: ${escapeSlackMrkdwn(platforms.join(', '))}\n` +
      `*Found*: ${results.totalJobs} jobs\n` +
      `*Matched*: ${matchedJobs.length} jobs\n\n` +
      `*Top Matches*:\n${topJobs}`
  );
  return {
    notified: delivery.sent,
    ...(delivery.reason ? { reason: delivery.reason } : {}),
  };
}

/**
 * @param {import('../../services/notifications.js').NotificationEnv} env
 * @param {string} message
 * @returns {Promise<void>}
 */
export async function sendNotification(env, message) {
  await sendSlackNotification(env, message);
}
