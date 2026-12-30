import { settleWithin } from '../../services/browser-session.js';
import { notifyDefectBestEffort } from '../../services/t3-defect-webhook/index.js';
import { fetchJobKoreaHistoryAfterLogin } from '../applications/jobkorea-history-login.js';
import { syncApplicationHistory } from '../../services/application-history/sync.js';
import {
  CRON_PUBLIC_JOB_SOURCES,
  PUBLIC_JOB_SOURCES,
  collectPublicJobs,
} from '../../services/public-jobs/collect.js';
import { refreshWantedSession } from '../wanted/mint-session.js';
import { planAutoApplyStart } from './auto-apply-start.js';

export const RESUME_SYNC_CRON = '0 21 * * *';
export const HEALTH_CHECK_CRON = '0 * * * *';
/** UTC hours of the hourly trigger that also collect public-sector/big-tech jobs: 07, 13, 19 KST. */
export const PUBLIC_JOBS_HOURS_UTC = Object.freeze([22, 4, 10]);
const HISTORY_SYNC_TIMEOUT_MS = 120_000;
/**
 * A JobKorea login holds only in the Browser Rendering browser that made it, and the browser pool
 * lends whichever browser is free, so a session minted before the history read stalls JobKorea's
 * pages whenever the read gets another browser. The read logs in inside its own browser instead,
 * as the on-demand route does.
 */
const HISTORY_ADAPTERS = Object.freeze({ jobkorea: fetchJobKoreaHistoryAfterLogin });
/**
 * A scheduled event gets 15 minutes of wall time. The cron waits at most 9 for the session
 * refresh; whatever it has not finished by then is left behind (not cancelled), and the history
 * sync and the workflow starts still run.
 */
export const SESSION_REFRESH_BUDGET_MS = 9 * 60_000;
/**
 * The resume-sync cron's preflight (the session refresh, then the history sync with its D1 writes
 * and sync_logs row) closes this long after the scheduled event starts. The history sync gets the
 * deadline: the cron stops waiting for it there, and no write batch or log row starts after it,
 * while a fetch, batch or log row already under way is left to finish, not cancelled. The
 * remaining 3 of the 15 minutes are kept for the auto-apply config read and the workflow starts.
 */
export const PREFLIGHT_BUDGET_MS = 12 * 60_000;
/** The discovery start's D1 config read; if it has not answered by then, only that start is skipped. */
export const CONFIG_READ_BUDGET_MS = 60_000;

/**
 * @typedef {{ create(options: { params: unknown }): Promise<unknown> }} WorkflowStarter
 * @typedef {'RESUME_SYNC_WORKFLOW' | 'CLEANUP_WORKFLOW' | 'APPLICATION_WORKFLOW' | 'HEALTH_CHECK_WORKFLOW' | 'DAILY_REPORT_WORKFLOW'} WorkflowBindingName
 * @typedef {Parameters<typeof refreshWantedSession>[0] & Parameters<typeof fetchJobKoreaHistoryAfterLogin>[0] & Parameters<typeof planAutoApplyStart>[0] & Parameters<typeof syncApplicationHistory>[0] & {
 *   RESUME_SYNC_CRON_DRY_RUN?: string;
 *   CLEANEYE_CRON_ENABLED?: string;
 *   DATA_GO_KR_API_KEY?: string;
 * } & Partial<Parameters<typeof collectPublicJobs>[0]> & { [Name in WorkflowBindingName]?: WorkflowStarter }} CronEnv
 * @typedef {{ waitUntil(promise: Promise<unknown>): void }} CronContext
 * @typedef {{ binding: WorkflowBindingName; params: unknown }} WorkflowStart
 */

/**
 * Refreshes the Wanted session that the history sync and the workflows read from KV. JobKorea is
 * not refreshed here: each JobKorea step logs in inside the browser it works in
 * (HISTORY_ADAPTERS here, the editor in ResumeSyncWorkflow).
 * @param {CronEnv} env
 * @returns {Promise<void>}
 */
async function refreshPlatformSessions(env) {
  const wanted = await refreshWantedSession(env);
  if (!wanted.ok) {
    console.warn('[cron] Wanted session refresh failed:', wanted.error);
    await notifyDefectBestEffort(env, {
      scope: 'cron',
      stage: 'session-refresh',
      errorType: 'wanted-session-refresh-failed',
      severity: 'P1',
      platform: 'wanted',
      summary: 'Cron Wanted session refresh failed',
      observed: String(wanted.error || 'unknown refresh error'),
    });
  }
}

/**
 * @param {CronEnv} env
 * @param {(env: CronEnv) => Promise<void>} refresh
 * @param {number} budgetMs
 * @returns {Promise<void>}
 */
async function refreshWithinBudget(env, refresh, budgetMs) {
  const finished = await settleWithin(
    refresh(env).then(() => true),
    budgetMs
  );
  if (!finished) {
    console.warn(
      `[cron] session refresh not finished within ${budgetMs} ms; continuing without it`
    );
  }
}

/**
 * Pulls Wanted/JobKorea application history into D1 so the auto-apply approval gate that runs
 * next already sees what was applied elsewhere. The sync itself stops writing at the preflight
 * deadline; a failure, or a write batch still in flight at the deadline, is logged and never
 * blocks a start.
 * @param {CronEnv} env
 * @param {typeof syncApplicationHistory} sync
 * @param {number} deadline epoch ms
 * @param {() => number} clock
 * @returns {Promise<void>}
 */
async function syncHistoryBestEffort(env, sync, deadline, clock) {
  const outcome = await settleWithin(
    sync(env, {
      timeoutMs: HISTORY_SYNC_TIMEOUT_MS,
      deadline,
      clock,
      adapters: HISTORY_ADAPTERS,
    }).then(
      (summary) => ({ summary }),
      (error) => ({ error })
    ),
    Math.max(0, deadline - clock())
  );
  if (outcome === null) {
    console.warn('[cron] application history sync still running at the preflight deadline');
  } else if ('error' in outcome) {
    const reason = describeReason(outcome.error);
    console.warn('[cron] application history sync failed:', reason);
    await notifyDefectBestEffort(env, {
      scope: 'cron',
      stage: 'history-sync',
      errorType: 'application-history-sync-failed',
      severity: 'P1',
      summary: 'Cron application history sync failed',
      observed: reason,
    });
  } else {
    const { summary } = outcome;
    console.info(
      '[cron] application history sync',
      summary.status,
      JSON.stringify(summary.platforms)
    );
  }
}

/**
 * @typedef {{
 *   sync: typeof syncApplicationHistory;
 *   refresh: (env: CronEnv) => Promise<void>;
 *   refreshBudgetMs: number;
 *   preflightBudgetMs: number;
 *   configBudgetMs: number;
 *   clock: () => number;
 * }} CronSteps
 */

/**
 * @param {CronEnv} env
 * @param {CronSteps} steps
 * @returns {Promise<WorkflowStart[]>}
 */
async function resumeSyncStarts(env, steps) {
  const { sync, refresh, refreshBudgetMs, preflightBudgetMs, configBudgetMs, clock } = steps;
  const deadline = clock() + preflightBudgetMs;
  if (env.RESUME_SYNC_WORKFLOW) {
    await refreshWithinBudget(env, refresh, Math.min(refreshBudgetMs, preflightBudgetMs));
  }
  await syncHistoryBestEffort(env, sync, deadline, clock);
  const dryRun = String(env.RESUME_SYNC_CRON_DRY_RUN ?? 'true').toLowerCase() !== 'false';
  const discovery = await settleWithin(planAutoApplyStart(env), configBudgetMs);
  if (discovery === null) {
    console.warn(
      `[cron] auto-apply config not read within ${configBudgetMs} ms; discovery skipped`
    );
  }
  return [
    { binding: 'RESUME_SYNC_WORKFLOW', params: { dryRun, source: 'cron' } },
    { binding: 'CLEANUP_WORKFLOW', params: { source: 'cron' } },
    ...(discovery ?? []),
  ];
}

/**
 * The weekly report rides the hourly trigger instead of a Cron Trigger of its own.
 * @param {number | undefined} scheduledTime
 * @returns {boolean}
 */
function isWeeklyReportHour(scheduledTime) {
  if (typeof scheduledTime !== 'number') return false;
  const at = new Date(scheduledTime);
  return at.getUTCDay() === 1 && at.getUTCHours() === 0;
}

/**
 * @param {string | undefined} cron
 * @param {CronEnv} env
 * @param {number | undefined} scheduledTime
 * @param {CronSteps} steps
 * @returns {Promise<WorkflowStart[]>}
 */
async function planStarts(cron, env, scheduledTime, steps) {
  if (cron === RESUME_SYNC_CRON) return resumeSyncStarts(env, steps);
  if (cron === HEALTH_CHECK_CRON) {
    /** @type {WorkflowStart[]} */
    const starts = [{ binding: 'HEALTH_CHECK_WORKFLOW', params: { source: 'cron' } }];
    if (isWeeklyReportHour(scheduledTime)) {
      starts.push({ binding: 'DAILY_REPORT_WORKFLOW', params: { type: 'weekly', source: 'cron' } });
    }
    return starts;
  }
  console.warn('[cron] No scheduled handler for cron:', cron);
  return [];
}

/**
 * @param {string | undefined} cron
 * @param {number | undefined} scheduledTime
 * @returns {boolean}
 */
function isPublicJobsRun(cron, scheduledTime) {
  if (cron !== HEALTH_CHECK_CRON || typeof scheduledTime !== 'number') return false;
  return PUBLIC_JOBS_HOURS_UTC.includes(new Date(scheduledTime).getUTCHours());
}

/**
 * Collects public-sector and big-tech postings into D1; a failure never fails the cron.
 * @param {CronEnv} env
 * @param {typeof collectPublicJobs} collect
 * @returns {Promise<void>}
 */
async function collectPublicJobsBestEffort(env, collect) {
  if (!env.JOB_DB) return;
  try {
    const cleaneyeFlag = String(env.CLEANEYE_CRON_ENABLED ?? '')
      .trim()
      .toLowerCase();
    const includeCleaneye =
      cleaneyeFlag === 'false'
        ? false
        : cleaneyeFlag === 'true' || Boolean(env.DATA_GO_KR_API_KEY?.trim());
    const sources = includeCleaneye ? PUBLIC_JOB_SOURCES : CRON_PUBLIC_JOB_SOURCES;
    const summary = await collect(env, { sources });
    console.info(
      '[cron] public jobs collection',
      summary.status,
      JSON.stringify({ sources: summary.sources, notifications: summary.notifications })
    );
  } catch (error) {
    const reason = describeReason(error);
    console.warn('[cron] public jobs collection failed:', reason);
    await notifyDefectBestEffort(env, {
      scope: 'cron',
      stage: 'public-jobs-collect',
      errorType: 'public-jobs-collection-failed',
      severity: 'P1',
      summary: 'Cron public/big-tech jobs collection failed',
      observed: reason,
    });
  }
}

/**
 * @param {CronEnv} env
 * @param {WorkflowStart} start
 * @returns {Promise<unknown>}
 */
async function startWorkflow(env, { binding, params }) {
  const workflow = env[binding];
  if (!workflow) throw new Error('binding is missing');
  return workflow.create({ params });
}

/**
 * @param {unknown} reason
 * @returns {string}
 */
function describeReason(reason) {
  return reason instanceof Error ? reason.message : String(reason);
}

/**
 * Route a Cloudflare scheduled() invocation by its matched cron expression.
 * - RESUME_SYNC_CRON   -> ResumeSyncWorkflow (dryRun unless RESUME_SYNC_CRON_DRY_RUN=false,
 *   after a best-effort Wanted session refresh (bounded by SESSION_REFRESH_BUDGET_MS)
 *   and application-history sync (JobKorea logs in inside the browser that reads), which
 *   runs before the auto-apply start so its existing deduplication gate sees it) plus
 *   CleanupWorkflow, plus a live ApplicationWorkflow start for Wanted and Remember when
 *   AUTO_APPLY_CRON_ENABLED is not false and D1 auto_apply_enabled is true. The workflow uses
 *   the configured score and retains its duplicate-job/company and prior-rejection gates.
 * - HEALTH_CHECK_CRON  -> HealthCheckWorkflow, plus DailyReportWorkflow with type 'weekly'
 *   when the scheduled time is Monday 00:00 UTC, plus a best-effort public-sector/big-tech posting
 *   collection into D1 at PUBLIC_JOBS_HOURS_UTC.
 * - anything else      -> logged and ignored.
 * Every start is attempted; if any rejects (or its binding is missing) the run throws
 * after all have settled so Cloudflare records the cron invocation as failed.
 * @param {{ cron?: string; scheduledTime?: number } | undefined} controller
 * @param {CronEnv} env
 * @param {CronContext} ctx
 * @param {{ syncApplicationHistory?: typeof syncApplicationHistory; refreshSessions?: CronSteps['refresh']; refreshBudgetMs?: number; preflightBudgetMs?: number; configBudgetMs?: number; clock?: () => number; collectPublicJobs?: typeof collectPublicJobs }} [deps]
 * @returns {Promise<void>}
 */
export async function scheduled(controller, env, ctx, deps = {}) {
  const steps = {
    sync: deps.syncApplicationHistory ?? syncApplicationHistory,
    refresh: deps.refreshSessions ?? refreshPlatformSessions,
    refreshBudgetMs: deps.refreshBudgetMs ?? SESSION_REFRESH_BUDGET_MS,
    preflightBudgetMs: deps.preflightBudgetMs ?? PREFLIGHT_BUDGET_MS,
    configBudgetMs: deps.configBudgetMs ?? CONFIG_READ_BUDGET_MS,
    clock: deps.clock ?? Date.now,
  };
  const collecting = isPublicJobsRun(controller?.cron, controller?.scheduledTime)
    ? collectPublicJobsBestEffort(env, deps.collectPublicJobs ?? collectPublicJobs)
    : null;
  if (collecting) ctx.waitUntil(collecting);
  const starts = await planStarts(controller?.cron, env, controller?.scheduledTime, steps);
  const runs = starts.map((start) => {
    const run = startWorkflow(env, start);
    ctx.waitUntil(run);
    return run;
  });
  const results = await Promise.allSettled(runs);
  await collecting;
  const failures = starts.flatMap((start, index) => {
    const result = results[index];
    return result.status === 'rejected'
      ? [`${start.binding} (${describeReason(result.reason)})`]
      : [];
  });
  if (failures.length > 0) {
    const message = `Cron "${controller?.cron}" failed to start: ${failures.join(', ')}`;
    await notifyDefectBestEffort(env, {
      scope: 'cron',
      stage: 'workflow-start',
      errorType: 'cron-workflow-start-failed',
      severity: 'P0',
      summary: message,
      observed: message,
      evidence: { cron: String(controller?.cron || ''), failedCount: failures.length },
    });
    throw new Error(message);
  }
}

export default { scheduled, RESUME_SYNC_CRON, HEALTH_CHECK_CRON };
