import { WantedAPI, WantedAPIError } from '@resume/shared/clients/wanted';
import { hasWantedCredentials, refreshWantedSession } from '../../handlers/wanted/mint-session.js';
import { readPlatformSession } from '../../services/platform-session.js';
import { interleaveJobsByKeyword } from './keyword-merge.js';
import { enrichWantedJobs, formatWantedExperience } from './wanted-detail.js';

const MAX_WANTED_KEYWORDS = 20;
const MAX_WANTED_CATEGORY_TAGS = 4;

/**
 * @typedef {import('./platforms.js').PlatformJob} PlatformJob
 * @typedef {import('./platforms.js').PlatformSearchContext} PlatformSearchContext
 * @typedef {import('./platforms.js').PlatformSearchCriteria} PlatformSearchCriteria
 */

/**
 * @param {PlatformSearchCriteria} criteria
 * @returns {string[]}
 */
function wantedKeywords(criteria) {
  if (!Array.isArray(criteria.keywords)) return [];
  const trimmed = criteria.keywords
    .filter((keyword) => typeof keyword === 'string')
    .map((keyword) => keyword.trim())
    .filter(Boolean);
  return [...new Set(trimmed)].slice(0, MAX_WANTED_KEYWORDS);
}

/**
 * @param {PlatformSearchCriteria} criteria
 * @returns {number[]}
 */
function wantedCategoryTagIds(criteria) {
  const raw = criteria.categoryTagIds;
  if (!Array.isArray(raw)) return [];
  const ids = raw.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0);
  return [...new Set(ids)].slice(0, MAX_WANTED_CATEGORY_TAGS);
}

/**
 * @param {import('@resume/types/wanted').WantedJob[]} jobs
 * @returns {PlatformJob[]}
 */
function mapWantedJobs(jobs) {
  return jobs.map((job) => ({
    id: `wanted-${job.id}`,
    company: job.company || 'Unknown',
    position: job.position || 'Unknown',
    url: job.sourceUrl,
    location: job.location || '',
    experience: formatWantedExperience({
      annual_from: job.experienceMin,
      annual_to: job.experienceMax,
    }),
    description: '',
  }));
}

/**
 * Share keyword transport, pagination and normalization with direct auto-apply.
 * @param {string} session
 * @param {string | undefined} keyword
 * @param {string | undefined} location
 * @returns {Promise<PlatformJob[]>}
 */
async function queryWanted(session, keyword, location) {
  const client = new WantedAPI(session);
  /** @type {{ jobs: import('@resume/types/wanted').WantedJob[] }} */
  const result = keyword
    ? await client.searchByKeyword(keyword, {
        locations: location || 'all',
        sort: 'job.latest_order',
      })
    : await client.searchJobs({ locations: location || 'all', limit: 100 });
  return mapWantedJobs(result.jobs);
}

/**
 * @param {string} session
 * @param {number} tagTypeId
 * @param {string | undefined} location
 * @returns {Promise<PlatformJob[]>}
 */
async function queryWantedCategory(session, tagTypeId, location) {
  const client = new WantedAPI(session);
  /** @type {{ jobs: import('@resume/types/wanted').WantedJob[] }} */
  const result = await client.searchJobs({
    tag_type_ids: tagTypeId,
    locations: location || 'all',
    limit: 100,
  });
  return mapWantedJobs(result.jobs);
}

/**
 * @param {PlatformSearchContext['env']} env
 * @returns {Promise<string>}
 */
async function refreshWantedSessionValue(env) {
  const refreshed = await refreshWantedSession(
    /** @type {Parameters<typeof refreshWantedSession>[0]} */ (env)
  );
  if (!refreshed.ok) throw new Error(`Wanted session refresh failed: ${refreshed.error}`);
  const minted = await readPlatformSession(env, 'wanted');
  if (!minted) throw new Error('No Wanted session after refresh');
  return minted;
}

/**
 * The KV Wanted session, minted when KV has none: it lives 12 hours from the daily 21:00 UTC
 * refresh, so a run started at another time of day would otherwise find none.
 * @param {PlatformSearchContext['env']} env
 * @returns {Promise<string>}
 */
async function wantedSession(env) {
  const stored = await readPlatformSession(env, 'wanted');
  if (stored) return stored;
  return refreshWantedSessionValue(env);
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
function isRejectedSession(error) {
  return error instanceof WantedAPIError && [401, 403].includes(Number(error.statusCode));
}

/**
 * Searches Wanted once per configured keyword (sequentially) and merges the
 * results in round-robin order by job id, then enriches them with their detail
 * text and address (the list endpoint carries neither). Without `criteria.keywords`
 * it runs the single `criteria.keyword` query. A 401/403 triggers a one-time session
 * refresh when credentials exist. A failing keyword is logged and skipped;
 * the first error is thrown only when every query fails.
 * @param {PlatformSearchContext} ctx
 * @param {PlatformSearchCriteria} criteria
 * @returns {Promise<PlatformJob[]>}
 */
export async function searchWanted(ctx, criteria) {
  let session = await wantedSession(ctx.env);
  let refreshed = false;
  const runWithRefresh = async (/** @type {(s: string) => Promise<PlatformJob[]>} */ execute) => {
    try {
      return await execute(session);
    } catch (error) {
      if (
        !refreshed &&
        isRejectedSession(error) &&
        hasWantedCredentials(/** @type {Parameters<typeof hasWantedCredentials>[0]} */ (ctx.env))
      ) {
        refreshed = true;
        session = await refreshWantedSessionValue(ctx.env);
        return execute(session);
      }
      throw error;
    }
  };
  const runQuery = (/** @type {string | undefined} */ keyword) =>
    runWithRefresh((activeSession) => queryWanted(activeSession, keyword, criteria.location));
  const keywords = wantedKeywords(criteria);
  const categoryTags = wantedCategoryTagIds(criteria);
  if (keywords.length === 0 && categoryTags.length === 0) {
    const jobs = await runQuery(criteria.keyword);
    return enrichWantedJobs(session, jobs);
  }

  /** @type {PlatformJob[][]} */
  const perSource = [];
  /** @type {unknown[]} */
  const errors = [];
  const totalQueries = keywords.length + categoryTags.length;
  for (const keyword of keywords) {
    try {
      perSource.push(await runQuery(keyword));
    } catch (error) {
      errors.push(error);
      console.warn(
        `[wanted-search] query for "${keyword}" failed: ${/** @type {Error} */ (error)?.message || error}`
      );
    }
  }
  for (const tagId of categoryTags) {
    try {
      perSource.push(
        await runWithRefresh((activeSession) =>
          queryWantedCategory(activeSession, tagId, criteria.location)
        )
      );
    } catch (error) {
      errors.push(error);
      console.warn(
        `[wanted-search] category tag ${tagId} failed: ${/** @type {Error} */ (error)?.message || error}`
      );
    }
  }
  if (errors.length === totalQueries) throw errors[0];
  return enrichWantedJobs(session, interleaveJobsByKeyword(perSource));
}
