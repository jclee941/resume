import { isCronSwitchOff } from '../scheduled/auto-apply-start.js';
import { getConfig, getTodayApplicationCount } from './db-helpers.js';
import { readPlatformSession } from '../../services/platform-session.js';
import { getT3DefectWebhookStatus } from '../../services/t3-defect-webhook/index.js';
import { DISABLED_PLATFORMS, SUPPORTED_PLATFORMS } from './constants.js';
import { jsonResponse } from '../../middleware/cors.js';
import {
  ATS_DRY_RUN_PLATFORMS,
  EXTERNAL_ATS_PLATFORMS,
} from '../../workflows/application/platforms.js';

/**
 * @typedef {import('./start-handler.js').AutoApplyStartHandlerEnv
 *   & Parameters<typeof readPlatformSession>[0]
 *   & {
 *       ATS_RUNNER?: import('../../workflows/application/ats-container-submit.js').AtsRunnerNamespace;
 *       ATS_RUNNER_TOKEN?: string;
 *       T3_DEFECT_WEBHOOK_URL?: string;
 *       T3_DEFECT_WEBHOOK_SECRET?: string;
 *     }} StatusEnv
 * @typedef {import('./db-helpers.js').D1DatabaseLike} StatusDb
 */

/**
 * @param {StatusEnv} env
 * @returns {Promise<Response>}
 */
export async function getAutoApplyStatus(env) {
  try {
    const config = await getConfig(env);
    const todayCount = await getTodayApplicationCount(env);
    /** @type {Record<string, Record<string, unknown>>} */
    const platformStatus = {};
    const pending = await getPendingApprovals(env);
    const pendingApprovals = pending.total;
    const pendingApprovalsByPlatform = pending.byPlatform
      ? Object.fromEntries(pending.byPlatform.entries())
      : {};
    const atsContainerBound = Boolean(env.ATS_RUNNER);
    const atsTokenConfigured =
      typeof env.ATS_RUNNER_TOKEN === 'string' && Boolean(env.ATS_RUNNER_TOKEN.trim());
    const atsContainerReady = atsContainerBound && atsTokenConfigured;
    const t3DefectWebhook = await getT3DefectWebhookStatus(
      /** @type {import('../../services/t3-defect-webhook/dispatch.js').T3DefectWebhookEnv} */ (
        /** @type {unknown} */ (env)
      )
    );

    for (const platform of SUPPORTED_PLATFORMS) {
      const count = await getTodayApplicationCount(env, platform);
      const disabled = DISABLED_PLATFORMS.includes(platform);
      const directPending = pending.byPlatform ? (pending.byPlatform.get(platform) ?? 0) : 0;
      platformStatus[platform] = {
        todayApplications: count,
        authenticated: disabled ? false : await hasPlatformSession(env, platform),
        mode: 'direct',
        pendingApprovals: directPending,
        ...(disabled && { disabled: true }),
      };
    }

    for (const platform of EXTERNAL_ATS_PLATFORMS) {
      const platformPending = pending.byPlatform
        ? (pending.byPlatform.get(platform) ?? 0)
        : pendingApprovals;
      if (atsContainerReady) {
        const count = await getTodayApplicationCount(env, platform);
        platformStatus[platform] = {
          todayApplications: count,
          mode: 'container-ats',
          submissions: 'approval-gated',
          containerReady: true,
          pendingApprovals: platformPending,
        };
      } else {
        platformStatus[platform] = {
          todayApplications: 0,
          mode: 'dry-run',
          redacted: true,
          submissions: 'disabled',
          pendingApprovals: platformPending,
        };
      }
    }

    return jsonResponse({
      enabled: config.autoApplyEnabled,
      liveStartEnabled:
        config.autoApplyEnabled && !isCronSwitchOff(env) && Boolean(env.APPLICATION_WORKFLOW),
      supportedPlatforms: [...SUPPORTED_PLATFORMS, ...EXTERNAL_ATS_PLATFORMS],
      disabledPlatforms: DISABLED_PLATFORMS,
      todayApplications: todayCount,
      maxDaily: config.maxDailyApplications,
      remaining: Math.max(0, config.maxDailyApplications - todayCount),
      minMatchScore: config.minMatchScore,
      keywords: config.keywords,
      dryRun: {
        enabledByDefault: true,
        atsAdapters: ATS_DRY_RUN_PLATFORMS,
      },
      atsRunner: {
        bound: atsContainerBound,
        tokenConfigured: atsTokenConfigured,
        ready: atsContainerReady,
        platforms: EXTERNAL_ATS_PLATFORMS,
      },
      t3DefectWebhook: {
        configured: t3DefectWebhook.configured,
        enabled: t3DefectWebhook.enabled,
        ready: t3DefectWebhook.ready,
      },
      pendingApprovals,
      pendingApprovalsByPlatform,
      platforms: platformStatus,
    });
  } catch (error) {
    console.error(
      '[auto-apply] status read failed:',
      error instanceof Error ? error.name : 'UnknownError'
    );
    return jsonResponse(
      { error: 'Automation status unavailable', code: 'AUTOMATION_STATUS_UNAVAILABLE' },
      503
    );
  }
}

/**
 * @param {StatusEnv} env
 * @param {string} platform
 * @returns {Promise<boolean>}
 */
async function hasPlatformSession(env, platform) {
  try {
    if (await readPlatformSession(env, platform)) return true;
    // JobKorea logs in inside Browser Rendering using device-trust cookies stored under auth:jobkorea-trust.
    if (platform === 'jobkorea') {
      return Boolean(await readPlatformSession(env, 'jobkorea-trust'));
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
function isMissingApprovalTableError(error) {
  const message =
    error && typeof error === 'object' && 'message' in error && error.message
      ? String(error.message)
      : String(error);
  return /no such table/i.test(message);
}

/**
 * Queries pending approval totals and per-platform counts in a single grouped query when
 * supported, falling back to the legacy count query only for mocks or missing-table schemas.
 * Transient D1 errors propagate so the status endpoint fails closed with 503.
 * @param {StatusEnv} env
 * @returns {Promise<{ total: number; byPlatform: Map<string, number> | null }>}
 */
async function getPendingApprovals(env) {
  const db = env?.JOB_DB;
  if (!db) return { total: 0, byPlatform: null };

  try {
    const grouped = await countPendingApprovalRequestsByPlatform(db);
    if (grouped.kind === 'grouped') {
      return { total: grouped.total, byPlatform: grouped.byPlatform };
    }
    const total = await countPendingApprovalRequests(db);
    if (total === 0) return { total: 0, byPlatform: new Map() };
    return { total, byPlatform: null };
  } catch (error) {
    if (!isMissingApprovalTableError(error)) throw error;
    return { total: await countPendingApplicationApprovals(db), byPlatform: null };
  }
}

/**
 * @param {StatusDb} db
 * @returns {Promise<{ kind: 'grouped'; total: number; byPlatform: Map<string, number> } | { kind: 'empty' | 'unsupported' }>}
 */
async function countPendingApprovalRequestsByPlatform(db) {
  const bound = db
    .prepare(
      'SELECT platform, COUNT(*) as count FROM approval_requests WHERE status IN (?, ?, ?) GROUP BY platform'
    )
    .bind('pending', 'review', 'manual_review');
  if (typeof bound.all !== 'function') return { kind: 'unsupported' };
  const response = await bound.all();
  const rows = Array.isArray(response?.results) ? response.results : [];
  if (rows.length === 0) return { kind: 'empty' };
  const hasPlatformShape = rows.every(
    (row) => row && typeof row === 'object' && 'platform' in row && 'count' in row
  );
  if (!hasPlatformShape) return { kind: 'unsupported' };
  /** @type {Map<string, number>} */
  const byPlatform = new Map();
  let total = 0;
  for (const row of rows) {
    const record = /** @type {{ platform?: unknown; count?: unknown }} */ (row);
    const key = String(record.platform || '')
      .trim()
      .toLowerCase();
    const count = Number(record.count) || 0;
    total += count;
    if (key) {
      byPlatform.set(key, (byPlatform.get(key) ?? 0) + count);
    }
  }
  return { kind: 'grouped', total, byPlatform };
}

/**
 * @param {StatusDb} db
 * @returns {Promise<number>}
 */
async function countPendingApprovalRequests(db) {
  const result = await db
    .prepare('SELECT COUNT(*) as count FROM approval_requests WHERE status IN (?, ?, ?)')
    .bind('pending', 'review', 'manual_review')
    .first();
  return result?.count || 0;
}

/**
 * @param {StatusDb} db
 * @returns {Promise<number>}
 */
async function countPendingApplicationApprovals(db) {
  const result = await db
    .prepare('SELECT COUNT(*) as count FROM applications WHERE status IN (?, ?, ?)')
    .bind('pending_approval', 'review', 'manual_review')
    .first();
  return result?.count || 0;
}
