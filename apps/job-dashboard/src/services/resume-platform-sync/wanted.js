import { WantedAPI, WantedAPIError } from '@resume/shared/clients/wanted';
import { mapToWantedFormat, syncWantedResume } from '@resume/shared/platform-sync/wanted';
import { withWantedSession } from '../../handlers/wanted/mint-session.js';

/**
 * @typedef {Parameters<typeof withWantedSession>[0]} WantedSyncEnv
 * @typedef {Parameters<typeof mapToWantedFormat>[0] & Parameters<typeof syncWantedResume>[3]} WantedSsot
 * @typedef {Parameters<typeof syncWantedResume>[0]} WantedResumeApi
 * @typedef {{ platform: 'wanted'; success: boolean; dryRun: boolean; error?: string; [key: string]: unknown }} WantedSyncOutcome
 * @typedef {{
 *   dryRun: boolean;
 *   targetResumeId?: string | null;
 *   createApi?: (cookies: string) => WantedResumeApi;
 *   refreshSession?: Parameters<typeof withWantedSession>[2] extends infer O ? O extends { refresh?: infer R } ? R : never : never;
 * }} WantedSyncOptions
 */

class WantedSessionRejectedError extends Error {
  /** @param {WantedSyncOutcome} outcome */
  constructor(outcome) {
    super(outcome.error ?? 'Wanted session rejected');
    this.outcome = outcome;
  }
}

/**
 * @param {string} cookies
 * @returns {WantedResumeApi}
 */
function createWantedApi(cookies) {
  return new WantedAPI(cookies);
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
function isRejectedSession(error) {
  if (error instanceof WantedSessionRejectedError) return true;
  return error instanceof WantedAPIError && [401, 403].includes(Number(error.statusCode));
}

/**
 * @param {Awaited<ReturnType<typeof syncWantedResume>>} result
 * @returns {WantedSyncOutcome}
 */
function formatLiveSyncOutcome(result) {
  return {
    platform: 'wanted',
    success: result.errors.length === 0,
    dryRun: false,
    updated: result.updated,
    errors: result.errors,
    ...(result.errors.length > 0
      ? { error: result.errors.map((entry) => `${entry.section}: ${entry.error}`).join('; ') }
      : {}),
  };
}

/**
 * Sync the SSoT resume to the stored Wanted resume with the KV `auth:wanted`
 * session, refreshing once if KV has no session or Wanted rejects it with 401/403.
 * Dry runs read the live resume and report what would be written.
 * @param {WantedSyncEnv} env
 * @param {WantedSsot} ssot
 * @param {WantedSyncOptions} options
 * @returns {Promise<WantedSyncOutcome>}
 */
export async function syncWantedFromSsot(env, ssot, options) {
  const { dryRun, targetResumeId, createApi = createWantedApi, refreshSession } = options;
  if (!targetResumeId) {
    return {
      platform: 'wanted',
      success: false,
      dryRun,
      error: 'No Wanted target resume ID (resumes.target_resume_id or targetResumeId)',
    };
  }

  const data = mapToWantedFormat(ssot);
  try {
    return await withWantedSession(
      env,
      async (cookies) => {
        const api = createApi(cookies);
        if (dryRun) {
          const current = await api.getResumeDetail(targetResumeId);
          return {
            platform: 'wanted',
            success: true,
            dryRun: true,
            wouldSync: {
              educations: data.educations,
              awards: (ssot.awards || []).map((award) => award.name),
              careers: data.careers.length,
              skills: data.skills.length,
            },
            current: {
              educations: current.educations || [],
              activities: (current.activities || []).map((activity) => activity.title),
              careers: (current.careers || []).map((career) => ({
                company: career.company?.name || career.company_name,
                start_time: career.start_time,
                end_time: career.end_time,
                projects: (career.projects || []).map((project) => project.title),
              })),
            },
          };
        }

        const result = await syncWantedResume(api, data, targetResumeId, ssot);
        const outcome = formatLiveSyncOutcome(result);
        const rejectedDetail =
          result.updated.length === 0 &&
          result.errors.some(
            (entry) => entry.section === 'resume_detail' && /\b40[13]\b/.test(entry.error)
          );
        if (rejectedDetail) {
          throw new WantedSessionRejectedError(outcome);
        }
        return outcome;
      },
      {
        isRejected: isRejectedSession,
        refresh: refreshSession,
        onMissing: () => ({
          platform: 'wanted',
          success: false,
          dryRun,
          error:
            'No Wanted session in KV (auth:wanted); mint one with POST /job/api/wanted/refresh-session',
        }),
      }
    );
  } catch (error) {
    if (error instanceof WantedSessionRejectedError) {
      return error.outcome;
    }
    throw error;
  }
}
