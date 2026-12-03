import { rememberFetch } from '../../services/remember/remember-fetch.js';
import {
  isAutoApplicable,
  searchRememberPostings,
  toRememberJob,
} from '../../services/remember/remember-jobs.js';
import { withBrowserFetchRetry } from '../../services/remember/remember-retry.js';
import { interleaveJobsByKeyword } from './keyword-merge.js';

const MAX_REMEMBER_KEYWORDS = 20;
const REMEMBER_PAGE_SIZE = 50;
const MAX_REMEMBER_PAGES = 2;
const MAX_REMEMBER_REQUESTS = 28;

/**
 * @typedef {import('./platforms.js').PlatformJob} PlatformJob
 * @typedef {import('./platforms.js').PlatformSearchCriteria} PlatformSearchCriteria
 */

/**
 * @param {PlatformSearchCriteria} criteria
 * @returns {string[]}
 */
function rememberKeywords(criteria) {
  const fromArray = Array.isArray(criteria.keywords)
    ? criteria.keywords
        .filter((keyword) => typeof keyword === 'string')
        .map((keyword) => keyword.trim())
        .filter(Boolean)
    : [];
  const raw = fromArray.length > 0 ? fromArray : [criteria.keyword];
  const trimmed = raw
    .filter((keyword) => typeof keyword === 'string')
    .map((keyword) => keyword.trim())
    .filter(Boolean);
  return [...new Set(trimmed)].slice(0, MAX_REMEMBER_KEYWORDS);
}

/**
 * @param {{ env?: Record<string, unknown> }} ctx
 * @param {PlatformSearchCriteria} criteria
 * @returns {Promise<PlatformJob[]>}
 */
export async function searchRemember(ctx, criteria) {
  const keywords = rememberKeywords(criteria);
  const fetchImpl = rememberFetch(ctx?.env);
  /** @type {Array<{ keyword: string; list: PlatformJob[]; seen: Set<string>; rawSeen: Set<string>; hasMore: boolean }>} */
  const buckets = keywords.map((keyword) => ({
    keyword,
    list: [],
    seen: new Set(),
    rawSeen: new Set(),
    hasMore: true,
  }));
  /** @type {unknown[]} */
  const errors = [];
  let requests = 0;

  for (let page = 1; page <= MAX_REMEMBER_PAGES; page += 1) {
    for (const bucket of buckets) {
      if (!bucket.hasMore || requests >= MAX_REMEMBER_REQUESTS) continue;
      requests += 1;
      try {
        const postings = await withBrowserFetchRetry(() =>
          searchRememberPostings(bucket.keyword, { page, per: REMEMBER_PAGE_SIZE, fetchImpl })
        );
        const rawBefore = bucket.rawSeen.size;
        for (const posting of postings) {
          bucket.rawSeen.add(String(posting.id));
          if (!isAutoApplicable(posting)) continue;
          const job = toRememberJob(posting);
          if (!bucket.seen.has(job.id)) {
            bucket.seen.add(job.id);
            bucket.list.push(job);
          }
        }
        if (postings.length < REMEMBER_PAGE_SIZE || bucket.rawSeen.size === rawBefore) {
          bucket.hasMore = false;
        }
      } catch (error) {
        bucket.hasMore = false;
        if (page === 1) errors.push(error);
        console.warn(
          `[remember-search] query for "${bucket.keyword}" (page ${page}) failed: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
  }
  if (keywords.length > 0 && errors.length === keywords.length) throw errors[0];
  return interleaveJobsByKeyword(
    buckets.filter((bucket) => bucket.list.length > 0).map((bucket) => bucket.list)
  );
}
