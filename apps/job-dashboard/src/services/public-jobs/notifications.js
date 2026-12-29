import { companyKey, loadAppliedCompanyKeys } from '../../handlers/auto-apply/duplicate-company.js';
import { isJobEligible } from '../../handlers/auto-apply/match-scoring.js';
import { loadMatchingConfig } from '../../workflows/application/matching-config.js';
import { isLiteLlmConfigured } from '../llm/litellm-client.js';
import { screenJobsBatch } from '../llm/job-screener.js';
import { escapeSlackMrkdwn, formatSlackLink } from '../notifications.js';
import { hasSuccessfulReceipt, saveDeliveryReceipt } from '../notifications/history-preferences.js';

/**
 * @typedef {{
 *   JOB_DB: {
 *     prepare(sql: string): {
 *       bind(...values: unknown[]): {
 *         first(): Promise<{ id?: string; status?: string } | null>;
 *         run?(): Promise<unknown>;
 *       };
 *       all?(): Promise<{ results?: Array<{ company?: unknown }> }>;
 *     };
 *   };
 *   NOTIFICATION_QUEUE?: { send(message: {
 *     id: string;
 *     type: 'slack' | 'approval';
 *     priority: 'normal';
 *     payload: {
 *       text: string;
 *       postingId: string;
 *       requestId?: string;
 *       job?: Record<string, unknown>;
 *       matchScore?: number;
 *     };
 *     createdAt: number;
 *   }): Promise<void> };
 *   LITELLM_API_KEY?: string;
 *   LITELLM_BASE_URL?: string;
 *   CLIPROXY_API_KEY?: string;
 *   [key: string]: unknown;
 * }} PublicJobNotificationEnv
 * @typedef {{ queued: number; failed: number; error?: string }} PublicJobNotificationSummary
 */

export const MAX_NOTIFICATIONS_PER_RUN = 15;
const PUBLIC_JOBS_LLM_BUDGET_MS = 60_000;

/**
 * Maps public-jobs/bigtech source ids onto execution platforms used by ApplicationWorkflow.
 * @param {string} source
 * @returns {string}
 */
export function mapPublicSourceToPlatform(source) {
  const normalized = String(source || '')
    .trim()
    .toLowerCase();
  if (normalized === 'coupang' || normalized === 'krafton') return 'greenhouse';
  return normalized;
}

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
 * @param {{ summary?: string; fitScore?: number } | null} [screening]
 * @returns {string}
 */
function postingCard(posting, screening = null) {
  const safeUrl = safeHttpUrl(posting.url);
  return [
    `*${escapeSlackMrkdwn(posting.company.slice(0, 100))}*`,
    escapeSlackMrkdwn(posting.title.slice(0, 180)),
    `지역: ${escapeSlackMrkdwn(posting.location ?? '공고 확인')}`,
    `연봉·급여: ${escapeSlackMrkdwn(posting.salary ?? '미공개 (공고 확인)')}`,
    `관련 분야: ${escapeSlackMrkdwn(posting.terms.join(', '))}`,
    `마감: ${escapeSlackMrkdwn(formatDeadlineKst(posting.deadline))}`,
    ...(screening?.summary
      ? [`Gemini 심사 (${screening.fitScore}/100): ${escapeSlackMrkdwn(screening.summary)}`]
      : []),
    ...(safeUrl ? [formatSlackLink(safeUrl, '공고 확인')] : []),
  ].join('\n');
}

/**
 * Ensures the daily parent row exists in `application_workflows` (FK for `approval_requests`)
 * and inserts a `pending` approval request without overwriting an existing decision.
 * @param {PublicJobNotificationEnv} env
 * @param {import('./repository.js').PublicPosting} posting
 * @param {Record<string, unknown>} job
 * @param {number} matchScore
 * @param {Date} now
 * @returns {Promise<{ created: true; requestId: string; status: string } | { created: false }>}
 */
async function ensureDiscoveryApprovalRequest(env, posting, job, matchScore, now) {
  const day = now.toISOString().slice(0, 10);
  const workflowId = `discovery-${day}`;
  const requestId = `approval-discovery-${posting.id}`;
  const platform = mapPublicSourceToPlatform(posting.source);
  const metadata = JSON.stringify({
    sourceUrl: safeHttpUrl(posting.url) || '',
    applicationUrl: safeHttpUrl(posting.url) || '',
    location: posting.location ?? '',
    description: String(posting.description || '').slice(0, 4_000),
    sourceRecordId: posting.id,
    originSource: posting.source,
    approvalMode: 'slack-immediate',
    ...(job.llmScreening ? { llmScreening: job.llmScreening } : {}),
  });

  const wfStmt = env.JOB_DB.prepare(
    `INSERT OR IGNORE INTO application_workflows (
      id, status, trigger_type, jobs_found, jobs_approved, jobs_applied, jobs_failed, started_at, data
    ) VALUES (?, 'completed', 'public-jobs-discovery', 0, 0, 0, 0, ?, '{}')`
  ).bind(workflowId, now.toISOString());
  if (typeof wfStmt.run !== 'function') return { created: false };
  await wfStmt.run();

  const existing = await env.JOB_DB.prepare(
    "SELECT id, status FROM approval_requests WHERE job_id = ? ORDER BY status = 'rejected' DESC LIMIT 1"
  )
    .bind(posting.id)
    .first();
  if (existing) {
    return existing.status === 'pending' && existing.id
      ? { created: true, requestId: String(existing.id), status: 'pending' }
      : { created: false };
  }

  const insertStmt = env.JOB_DB.prepare(
    `INSERT OR IGNORE INTO approval_requests (
      id, workflow_id, job_id, job_title, company, platform,
      match_score, status, approval_metadata, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, datetime('now'))`
  ).bind(
    requestId,
    workflowId,
    posting.id,
    posting.title,
    posting.company,
    platform,
    matchScore,
    metadata
  );
  if (typeof insertStmt.run === 'function') {
    await insertStmt.run();
  }
  return { created: true, requestId, status: 'pending' };
}

/**
 * Queue open, unreviewed/recommended postings that have no successful delivery receipt.
 * Creates approval requests in D1 so Slack cards carry interactive approve/reject buttons,
 * falling back cleanly to plain Slack alerts if `approval_requests` is unavailable.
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
  if (cap === 0) return summary;
  const prioritized = [...postings].sort((a, b) => (b.score || 0) - (a.score || 0));
  const useLiteLlm = isLiteLlmConfigured(env);

  /** @type {Set<string>} */
  const appliedCompanyKeys = await loadAppliedCompanyKeys(
    /** @type {Parameters<typeof loadAppliedCompanyKeys>[0]} */ (env)
  );
  const matchingConfig = await loadMatchingConfig(
    /** @type {Parameters<typeof loadMatchingConfig>[0]} */ (env)
  );
  /** @type {Set<string>} */
  const seenCompaniesInRun = new Set();

  /** @type {Array<{ id: string; posting: import('./repository.js').PublicPosting; rawScore: number; job: Record<string, unknown> }>} */
  const shortlist = [];

  for (const posting of prioritized) {
    if (shortlist.length >= cap) break;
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

      if (
        !isJobEligible(
          {
            company: posting.company,
            position: posting.title,
            description: posting.description,
          },
          matchingConfig
        )
      ) {
        continue;
      }

      const cKey = companyKey(posting.company);
      if (cKey && (appliedCompanyKeys.has(cKey) || seenCompaniesInRun.has(cKey))) {
        continue;
      }

      /** @type {{ id?: string; status?: string } | null} */
      let existingApproval = null;
      try {
        existingApproval = await env.JOB_DB.prepare(
          "SELECT id, status FROM approval_requests WHERE job_id = ? ORDER BY status = 'rejected' DESC LIMIT 1"
        )
          .bind(posting.id)
          .first();
      } catch {
        // approval_requests may be unavailable in legacy schemas; preserve plain-Slack fallback.
      }
      if (existingApproval && existingApproval.status !== 'pending') {
        continue;
      }
      if (existingApproval?.status === 'pending' && existingApproval.id) {
        const requiredChannels = [
          'slack',
          ...(typeof env.AUTOMATION_WEBHOOK_URL === 'string' && env.AUTOMATION_WEBHOOK_URL.trim()
            ? ['webhook']
            : []),
        ];
        const receiptChecks = await Promise.all(
          requiredChannels.map((channel) =>
            hasSuccessfulReceipt(
              env.JOB_DB,
              `approval-channel:${String(existingApproval.id)}:${channel}`
            )
          )
        );
        if (receiptChecks.every(Boolean)) {
          await saveDeliveryReceipt(env.JOB_DB, {
            id,
            eventType: 'public_job',
            data: { postingId: posting.id, requestId: String(existingApproval.id) },
            channels: requiredChannels,
            status: 'success',
            results: Object.fromEntries(
              requiredChannels.map((channel) => [channel, { sent: true, deduplicated: true }])
            ),
          });
          continue;
        }
      }

      if (cKey) seenCompaniesInRun.add(cKey);
      const platform = mapPublicSourceToPlatform(posting.source);
      const rawScore = Number.isFinite(Number(posting.score))
        ? Math.max(0, Math.min(100, Math.round(Number(posting.score))))
        : 60;
      shortlist.push({
        id,
        posting,
        rawScore,
        job: {
          id: posting.id,
          sourceId: posting.id,
          source: platform,
          platform,
          company: posting.company,
          position: posting.title,
          location: posting.location ?? '',
          sourceUrl: safeHttpUrl(posting.url) || '',
          applicationUrl: safeHttpUrl(posting.url) || '',
          description: posting.description,
          salary: posting.salary ?? null,
          matchScore: rawScore,
          sourceRecordId: posting.id,
        },
      });
    } catch (error) {
      summary.failed += 1;
      summary.error ??= error instanceof Error ? error.message : String(error);
    }
  }

  /** @type {Array<{ llmScreening?: import('../llm/job-screener.js').LlmScreeningResult }>} */
  let screenedJobs = shortlist.map((item) => item.job);
  if (useLiteLlm && shortlist.length > 0) {
    try {
      const batch = await screenJobsBatch(
        env,
        shortlist.map((item) => item.job),
        { maxJobs: cap, concurrency: 2, budgetMs: PUBLIC_JOBS_LLM_BUDGET_MS }
      );
      screenedJobs = batch.jobs;
    } catch (screenError) {
      console.warn(
        '[public-jobs/notifications] batch Gemini screening failed:',
        screenError instanceof Error ? screenError.message : String(screenError)
      );
    }
  }

  for (let i = 0; i < shortlist.length; i += 1) {
    const { id, posting, rawScore, job } = shortlist[i];
    try {
      const screened = screenedJobs[i]?.llmScreening;
      /** @type {{ summary?: string; fitScore?: number } | null} */
      let screeningSummary = null;
      if (screened?.screened) {
        if (screened.recommendation === 'skip') {
          const dismissStmt = env.JOB_DB.prepare(
            "UPDATE job_search_results SET status = 'dismissed', updated_at = datetime('now') WHERE id = ?"
          ).bind(posting.id);
          if (typeof dismissStmt.run === 'function') {
            await dismissStmt.run();
          }
          continue;
        }
        job.llmScreening = screened;
        screeningSummary = screened;
      }

      /** @type {{ created: true; requestId: string; status: string } | { created: false } | null} */
      let approval = null;
      try {
        approval = await ensureDiscoveryApprovalRequest(env, posting, job, rawScore, now);
      } catch (approvalError) {
        console.warn(
          '[public-jobs/notifications] approval_requests unavailable, falling back to plain alert:',
          approvalError instanceof Error ? approvalError.message : String(approvalError)
        );
      }

      if (approval && !approval.created) continue;

      await queue.send({
        id,
        type: approval?.created ? 'approval' : 'slack',
        priority: 'normal',
        payload: {
          text: postingCard(posting, screeningSummary),
          postingId: posting.id,
          ...(approval?.created
            ? { requestId: approval.requestId, job, matchScore: rawScore }
            : {}),
        },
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
