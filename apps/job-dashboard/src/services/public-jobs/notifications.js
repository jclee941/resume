import { escapeSlackMrkdwn, formatSlackLink } from '../notifications.js';

/**
 * @typedef {{
 *   JOB_DB: {
 *     prepare(sql: string): {
 *       bind(...values: unknown[]): { first(): Promise<{ id: string } | null> };
 *     };
 *   };
 *   NOTIFICATION_QUEUE?: { send(message: {
 *     id: string;
 *     type: 'slack';
 *     priority: 'normal';
 *     payload: { text: string; postingId: string };
 *     createdAt: number;
 *   }): Promise<void> };
 * }} PublicJobNotificationEnv
 * @typedef {{ queued: number; failed: number; error?: string }} PublicJobNotificationSummary
 */

export const MAX_NOTIFICATIONS_PER_RUN = 15;

/**
 * @param {string | null | undefined} deadline
 * @returns {string}
 */
function formatDeadlineKst(deadline) {
  if (!deadline) return '공고 확인';
  const parsed = Date.parse(deadline);
  if (!Number.isFinite(parsed)) return '공고 확인';
  return new Date(parsed + 9 * 3_600_000).toISOString().slice(0, 10);
}

/**
 * @param {string | null | undefined} rawUrl
 * @returns {string | null}
 */
function safeHttpUrl(rawUrl) {
  const value = String(rawUrl ?? '').trim();
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/**
 * @param {import('./repository.js').PublicPosting} posting
 * @returns {string}
 */
function postingCard(posting) {
  const safeUrl = safeHttpUrl(posting.url);
  return [
    `*${escapeSlackMrkdwn(posting.company.slice(0, 100))}*`,
    escapeSlackMrkdwn(posting.title.slice(0, 180)),
    `지역: ${escapeSlackMrkdwn(posting.location ?? '공고 확인')}`,
    `연봉·급여: ${escapeSlackMrkdwn(posting.salary ?? '미공개 (공고 확인)')}`,
    `관련 분야: ${escapeSlackMrkdwn(posting.terms.join(', '))}`,
    `마감: ${escapeSlackMrkdwn(formatDeadlineKst(posting.deadline))}`,
    ...(safeUrl ? [formatSlackLink(safeUrl, '공고 확인')] : []),
  ].join('\n');
}

/**
 * Queue open, unreviewed/recommended postings that have no successful delivery receipt.
 * The consumer also checks the stable id before delivery so queue redelivery is harmless.
 * Capped per run below Slack's per-minute rate limit so large harvests do not spill to DLQ.
 * @param {PublicJobNotificationEnv} env
 * @param {import('./repository.js').PublicPosting[]} postings
 * @param {Date} now
 * @param {{ maxNotifications?: number }} [options]
 * @returns {Promise<PublicJobNotificationSummary>}
 */
export async function enqueuePublicJobNotifications(env, postings, now, options = {}) {
  /** @type {PublicJobNotificationSummary} */
  const summary = { queued: 0, failed: 0 };
  const queue = env.NOTIFICATION_QUEUE;
  if (!queue) return summary;
  const cap = Math.max(0, options.maxNotifications ?? MAX_NOTIFICATIONS_PER_RUN);
  const prioritized = [...postings].sort((a, b) => (b.score || 0) - (a.score || 0));
  for (const posting of prioritized) {
    if (summary.queued >= cap) break;
    const id = `public-job:${posting.id}`;
    try {
      const pending = await env.JOB_DB.prepare(
        `SELECT j.id FROM job_search_results AS j
         LEFT JOIN notification_history AS n ON n.id = ?
         WHERE j.id = ? AND j.status IN ('new', 'recommended')
           AND (j.expires_at IS NULL OR datetime(j.expires_at) >= datetime(?))
           AND (n.status IS NULL OR n.status != 'success')`
      )
        .bind(id, posting.id, now.toISOString())
        .first();
      if (!pending) continue;
      await queue.send({
        id,
        type: 'slack',
        priority: 'normal',
        payload: { text: postingCard(posting), postingId: posting.id },
        createdAt: now.getTime(),
      });
      summary.queued += 1;
    } catch (error) {
      summary.failed += 1;
      summary.error ??= error instanceof Error ? error.message : String(error);
    }
  }
  return summary;
}
