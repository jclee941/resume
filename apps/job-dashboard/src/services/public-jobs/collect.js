/**
 * @fileoverview Collects open public-sector and big-tech IT/security postings into D1
 * `job_search_results`. Runs from the hourly cron at PUBLIC_JOBS_HOURS_UTC and on
 * demand (POST /api/public-jobs/collect). Sources are independent: a failing source is reported
 * and the others still save. Detail pages are read only for candidates, at most `detailBudget`
 * per source, which keeps a run far below the Worker subrequest limit.
 * @module services/public-jobs/collect
 */
import { collectAlio } from './alio.js';
import { BIGTECH_COLLECTORS } from '../bigtech-jobs/index.js';
import { collectCleaneye } from './cleaneye.js';
import { collectGojobs } from './gojobs.js';
import { enqueuePublicJobNotifications } from './notifications.js';
import { upsertPublicPostings } from './repository.js';
import { kstDate, mapSettled } from './text.js';

export const PUBLIC_JOB_SOURCES = /** @type {const} */ ([
  'alio',
  'cleaneye',
  'gojobs',
  'amazon',
  'line',
  'naver',
  'daangn',
  'kakao',
  'toss',
  'coupang',
  'krafton',
  'woowahan',
  'greeting',
  'jumpit',
  'jobkorea',
]);
export const CRON_PUBLIC_JOB_SOURCES = Object.freeze(
  PUBLIC_JOB_SOURCES.filter((source) => source !== 'cleaneye')
);
export const DEFAULT_DETAIL_BUDGET = 25;
const SOURCE_CONCURRENCY = 4;

const COLLECTORS = {
  alio: collectAlio,
  cleaneye: collectCleaneye,
  gojobs: collectGojobs,
  ...BIGTECH_COLLECTORS,
};

/**
 * @typedef {typeof PUBLIC_JOB_SOURCES[number]} PublicJobSource
 * @typedef {{ listed: number; candidates: number; failed: number; saved: number } | { error: string }} SourceOutcome
 * @typedef {{
 *   status: 'success' | 'partial' | 'failed';
 *   collectedAt: string;
 *   sources: Partial<Record<PublicJobSource, SourceOutcome>>;
 *   notifications?: import('./notifications.js').PublicJobNotificationSummary;
 * }} CollectSummary
 * @typedef {{ JOB_DB: import('./repository.js').D1Like; DATA_GO_KR_API_KEY?: string } & import('./notifications.js').PublicJobNotificationEnv} CollectEnv
 * @typedef {{
 *   fetcher?: import('./text.js').Fetcher;
 *   clock?: () => Date;
 *   sources?: readonly PublicJobSource[];
 *   detailBudget?: number;
 * }} CollectOptions
 */

/**
 * @param {CollectEnv} env
 * @param {CollectOptions} [options]
 * @returns {Promise<CollectSummary>}
 */
export async function collectPublicJobs(env, options = {}) {
  const {
    fetcher = fetch,
    clock = () => new Date(),
    sources = PUBLIC_JOB_SOURCES,
    detailBudget = DEFAULT_DETAIL_BUDGET,
  } = options;
  const now = clock();
  const today = kstDate(now);
  /** @type {CollectSummary['sources']} */
  const outcomes = {};
  /** @type {Map<string, import('./repository.js').PublicPosting>} */
  const uniquePostings = new Map();
  const settled = await mapSettled([...sources], SOURCE_CONCURRENCY, async (source) => {
    const harvest = await COLLECTORS[source](fetcher, {
      today,
      budget: detailBudget,
      ...(source === 'cleaneye' && env.DATA_GO_KR_API_KEY
        ? { apiKey: env.DATA_GO_KR_API_KEY }
        : {}),
    });
    const saved = await upsertPublicPostings(env.JOB_DB, harvest.postings, now);
    return { source, harvest, saved };
  });
  for (let index = 0; index < sources.length; index += 1) {
    const source = sources[index];
    const result = settled[index];
    if (result.status === 'fulfilled') {
      const { harvest, saved } = result.value;
      for (const posting of harvest.postings) {
        if (!uniquePostings.has(posting.id)) uniquePostings.set(posting.id, posting);
      }
      const { listed, candidates, failed } = harvest;
      outcomes[source] = { listed, candidates, failed, saved };
    } else {
      const error = result.reason;
      outcomes[source] = { error: error instanceof Error ? error.message : String(error) };
    }
  }
  const postings = [...uniquePostings.values()];
  const notifications = env.NOTIFICATION_QUEUE
    ? await enqueuePublicJobNotifications(env, postings, now)
    : undefined;
  const errors = Object.values(outcomes).filter((outcome) => 'error' in outcome).length;
  const status =
    errors === 0 && !notifications?.failed
      ? 'success'
      : errors === sources.length
        ? 'failed'
        : 'partial';
  return {
    status,
    collectedAt: now.toISOString(),
    sources: outcomes,
    ...(notifications ? { notifications } : {}),
  };
}
