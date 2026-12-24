import { isCronSwitchOff } from '../scheduled/auto-apply-start.js';
import { getConfig, getTodayApplicationCount } from './db-helpers.js';
import { readPlatformSession } from '../../services/platform-session.js';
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
    const pendingApprovals = await getPendingApprovalCount(env);
    const atsContainerBound = Boolean(env.ATS_RUNNER);
    const atsTokenConfigured =
      typeof env.ATS_RUNNER_TOKEN === 'string' && Boolean(env.ATS_RUNNER_TOKEN.trim());
    const atsContainerReady = atsContainerBound && atsTokenConfigured;

    for (const platform of SUPPORTED_PLATFORMS) {
      const count = await getTodayApplicationCount(env, platform);
      const disabled = DISABLED_PLATFORMS.includes(platform);
      platformStatus[platform] = {
        todayApplications: count,
        authenticated: disabled ? false : await hasPlatformSession(env, platform),
        mode: 'direct',
        ...(disabled && { disabled: true }),
      };
    }

    for (const platform of EXTERNAL_ATS_PLATFORMS) {
      if (atsContainerReady) {
        const count = await getTodayApplicationCount(env, platform);
        platformStatus[platform] = {
          todayApplications: count,
          mode: 'container-ats',
          submissions: 'approval-gated',
          containerReady: true,
          pendingApprovals,
        };
      } else {
        platformStatus[platform] = {
          todayApplications: 0,
          mode: 'dry-run',
          redacted: true,
          submissions: 'disabled',
          pendingApprovals,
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
      pendingApprovals,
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
    return Boolean(await readPlatformSession(env, platform));
  } catch {
    return false;
  }
}

/**
 * @param {StatusEnv} env
 * @returns {Promise<number>}
 */
async function getPendingApprovalCount(env) {
  const db = env?.JOB_DB;
  if (!db) return 0;

  try {
    return await countPendingApprovalRequests(db);
  } catch {
    return countPendingApplicationApprovals(db);
  }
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
