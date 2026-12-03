import { JOB_CATEGORIES } from '@resume/shared/clients/wanted';
import { DEFAULT_USER_AGENT } from '@resume/shared/ua';
import { hasWantedCredentials, refreshWantedSession } from '../../handlers/wanted/mint-session.js';
import { collectJobKoreaDiscovery } from '../../services/bigtech-jobs/jobkorea.js';
import { collectJumpit } from '../../services/bigtech-jobs/jumpit.js';
import { kstDate } from '../../services/public-jobs/text.js';
import { rememberFetch } from '../../services/remember/remember-fetch.js';
import { resolveWantedSession } from './session.js';

const MAX_CRAWL_KEYWORDS = 12;

/**
 * @typedef {{
 *   keyword?: unknown;
 *   keywords?: unknown;
 *   limit?: unknown;
 *   offset?: unknown;
 *   location?: string;
 *   [key: string]: unknown;
 * }} CrawlCriteria
 *
 * @typedef {import('./session.js').SessionEnv &
 *   import('../../handlers/wanted/mint-session.js').WantedEnv &
 *   import('../../services/remember/remember-fetch.js').RememberBrowserEnv & {
 *     SESSIONS: { get(key: string): Promise<string | null>; put?: Function };
 *   }} CrawlerEnv
 *
 * @typedef {{
 *   id: string;
 *   company: string;
 *   position: string;
 *   url: string;
 *   location: string;
 *   experience: string | number;
 *   description?: string;
 * }} CrawledPosting
 *
 * @typedef {{ jobs: CrawledPosting[]; error?: string }} CrawlResult
 *
 * @typedef {{
 *   id: string | number;
 *   company?: { name?: string };
 *   position?: string;
 *   address?: { location?: string };
 *   years?: string | number;
 *   annual_from?: number;
 *   annual_to?: number;
 * }} WantedJobPosting
 *
 * @typedef {{
 *   id?: string | number;
 *   organization?: { name?: string };
 *   company?: { name?: string };
 *   title?: string;
 *   location?: { name?: string };
 *   address?: { full_location?: string };
 *   addresses?: Array<{ address_level1?: string; address_level2?: string }>;
 *   career_period?: string | number;
 *   job_description?: string;
 *   qualifications?: string;
 *   preferred_qualifications?: string;
 * }} RememberJobPosting
 */

/**
 * @param {CrawlCriteria} [criteria]
 * @returns {string[]}
 */
function normalizeKeywords(criteria = {}) {
  /** @type {string[]} */
  const collected = [];
  for (const candidate of [criteria?.keywords, criteria?.keyword]) {
    const values = Array.isArray(candidate) ? candidate : [candidate];
    for (const value of values) {
      if (typeof value !== 'string') continue;
      for (const part of value.split(',')) {
        const trimmed = part.trim();
        if (trimmed && !collected.includes(trimmed)) collected.push(trimmed);
      }
    }
  }
  return collected.slice(0, MAX_CRAWL_KEYWORDS);
}

/**
 * @param {CrawlerEnv} env
 * @param {string} platform
 * @param {CrawlCriteria} criteria
 * @returns {Promise<CrawlResult>}
 */
export async function crawlPlatform(env, platform, criteria) {
  /** @type {Record<string, () => Promise<CrawlResult>>} */
  const clients = {
    wanted: () => crawlWanted(env, criteria),
    linkedin: () => crawlLinkedIn(criteria),
    remember: () => crawlRemember(criteria, env),
    jobkorea: () => crawlJobKorea(),
    jumpit: () => crawlJumpit(),
  };

  const crawler = clients[platform];
  if (!crawler) {
    throw new Error(`Unknown platform: ${platform}`);
  }

  return await crawler();
}

/**
 * @param {CrawlerEnv} env
 * @returns {Promise<{ ok: true; cookies: string } | { ok: false; error: string }>}
 */
async function readWantedCrawlCookies(env) {
  const session = await env.SESSIONS.get('auth:wanted');
  if (!session) {
    return { ok: false, error: 'Authentication required: Wanted session missing' };
  }
  const { cookies, sessionValid } = await resolveWantedSession(env, session);
  if (!sessionValid) {
    return { ok: false, error: 'Authentication required: invalid Wanted session' };
  }
  return { ok: true, cookies };
}

/**
 * @param {CrawlerEnv} env
 * @param {CrawlCriteria} [criteria]
 * @returns {Promise<CrawlResult>}
 */
export async function crawlWanted(env, criteria = {}) {
  const canRefresh = hasWantedCredentials(env);
  let refreshed = false;
  let resolved = await readWantedCrawlCookies(env);
  if (!resolved.ok) {
    if (!canRefresh) {
      return { jobs: [], error: resolved.error };
    }
    const minted = await refreshWantedSession(
      /** @type {Parameters<typeof refreshWantedSession>[0]} */ (env)
    );
    if (!minted.ok) {
      return { jobs: [], error: `Authentication required: ${minted.error}` };
    }
    refreshed = true;
    resolved = await readWantedCrawlCookies(env);
    if (!resolved.ok) {
      return { jobs: [], error: resolved.error };
    }
  }

  try {
    const keywords = normalizeKeywords(criteria);
    const activeQueries = keywords.length > 0 ? keywords : [''];
    const limit = Math.min(Number(criteria?.limit ?? 20) || 20, 20);
    const offset = Number(criteria?.offset ?? 0) || 0;
    const locations = criteria?.location || 'all';
    let activeCookies = resolved.cookies;
    /** @type {Map<string, CrawledPosting>} */
    const seen = new Map();
    let failed = 0;
    let firstError = '';

    for (const keyword of activeQueries) {
      const url = keyword
        ? `https://www.wanted.co.kr/api/chaos/search/v1/position?${new URLSearchParams({
            country: 'kr',
            query: keyword,
            limit: String(limit),
            offset: String(offset),
            locations,
            sort: 'job.latest_order',
          })}`
        : `https://www.wanted.co.kr/api/v4/jobs?${new URLSearchParams({
            country: 'kr',
            tag_type_ids: String(JOB_CATEGORIES.security),
            limit: String(limit),
            offset: String(offset),
            locations,
            job_sort: 'job.latest_order',
          })}`;
      const fetchJobs = (/** @type {string} */ cookies) =>
        fetch(url, {
          headers: {
            Cookie: cookies,
            'User-Agent': DEFAULT_USER_AGENT,
          },
        });
      let response = await fetchJobs(activeCookies);
      if ((response.status === 401 || response.status === 403) && !refreshed && canRefresh) {
        refreshed = true;
        const minted = await refreshWantedSession(
          /** @type {Parameters<typeof refreshWantedSession>[0]} */ (env)
        );
        if (minted.ok) {
          const nextResolved = await readWantedCrawlCookies(env);
          if (nextResolved.ok) {
            activeCookies = nextResolved.cookies;
            response = await fetchJobs(activeCookies);
          }
        }
      }

      if (!response.ok) {
        failed += 1;
        firstError ||= `API error: ${response.status}`;
        continue;
      }

      /** @type {{ data?: WantedJobPosting[] }} */
      const data = await response.json();
      for (const job of data.data || []) {
        const id = `wanted-${job.id}`;
        if (seen.has(id)) continue;
        seen.set(id, {
          id,
          company: job.company?.name || 'Unknown',
          position: job.position || 'Unknown',
          url: `https://www.wanted.co.kr/wd/${job.id}`,
          location: job.address?.location || '',
          experience: job.years || '',
        });
      }
    }

    if (failed === activeQueries.length && firstError) {
      return { jobs: [], error: firstError };
    }
    return { jobs: [...seen.values()] };
  } catch (error) {
    return { jobs: [], error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * @param {CrawlCriteria} [criteria]
 * @returns {Promise<CrawlResult>}
 */
export async function crawlLinkedIn(criteria = {}) {
  try {
    const keywords = normalizeKeywords(criteria);
    const activeQueries = keywords.length > 0 ? keywords : [''];
    const location = encodeURIComponent(criteria?.location || '');
    /** @type {Map<string, CrawledPosting>} */
    const seen = new Map();
    let failed = 0;
    let firstError = '';

    for (const rawKeyword of activeQueries) {
      const keyword = encodeURIComponent(rawKeyword);
      const response = await fetch(
        `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=${keyword}&location=${location}&f_TPR=r604800&position=0&pageNum=0`,
        {
          headers: {
            'User-Agent': DEFAULT_USER_AGENT,
          },
        }
      );

      if (!response.ok) {
        failed += 1;
        firstError ||= `API error: ${response.status}`;
        continue;
      }

      const html = await response.text();
      const jobPattern =
        /<div[^>]*class="[^"]*base-card[^"]*"[^>]*data-entity-urn="urn:li:jobPosting:(\d+)"[^>]*>[\s\S]*?<h3[^>]*class="[^"]*base-search-card__title[^"]*"[^>]*>([^<]+)<\/h3>[\s\S]*?<h4[^>]*class="[^"]*base-search-card__subtitle[^"]*"[^>]*>[\s\S]*?<a[^>]*>([^<]+)<\/a>/gi;

      for (;;) {
        const match = jobPattern.exec(html);
        if (match === null) break;

        const sourceId = (match[1] || '').trim();
        const position = (match[2] || '').trim();
        const company = (match[3] || '').trim();
        if (!sourceId) continue;

        const id = `linkedin-${sourceId}`;
        if (seen.has(id)) continue;
        seen.set(id, {
          id,
          company,
          position,
          url: `https://www.linkedin.com/jobs/view/${sourceId}`,
          location: criteria?.location || '',
          experience: '',
        });
      }
    }

    if (failed === activeQueries.length && firstError) {
      return { jobs: [], error: firstError };
    }
    return { jobs: [...seen.values()] };
  } catch (error) {
    return { jobs: [], error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * @param {CrawlCriteria} [criteria]
 * @param {import('../../services/remember/remember-fetch.js').RememberBrowserEnv} [env]
 * @returns {Promise<CrawlResult>}
 */
export async function crawlRemember(criteria = {}, env = undefined) {
  try {
    const fetchImpl = rememberFetch(env);
    const keywords = normalizeKeywords(criteria);
    const activeQueries = keywords.length > 0 ? keywords : [''];
    const headers = {
      Accept: 'application/json',
      Origin: 'https://career.rememberapp.co.kr',
      Referer: 'https://career.rememberapp.co.kr/job/postings',
      'User-Agent': DEFAULT_USER_AGENT,
    };
    /** @type {Map<string, CrawledPosting>} */
    const seen = new Map();
    let failed = 0;
    let firstError = '';

    for (const keyword of activeQueries) {
      const response = keyword
        ? await fetchImpl('https://career-api.rememberapp.co.kr/job_postings/search', {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ page: 1, per: 50, search: { keywords: [keyword] } }),
          })
        : await fetchImpl(
            'https://career-api.rememberapp.co.kr/job_postings/curations?tab=STEP_UP&page=1&per=50',
            {
              method: 'GET',
              headers,
            }
          );

      if (!response.ok) {
        failed += 1;
        firstError ||= `API error: ${response.status}`;
        continue;
      }

      const data = await response.json();
      /** @type {RememberJobPosting[]} */
      const rawJobs = Array.isArray(data?.data?.job_postings)
        ? data.data.job_postings
        : Array.isArray(data?.data)
          ? data.data
          : [];

      for (const job of rawJobs) {
        if (!job?.id) continue;
        const id = `remember-${job.id}`;
        if (seen.has(id)) continue;
        const address = job.addresses?.[0];
        const fallbackLocation = [address?.address_level1, address?.address_level2]
          .filter(Boolean)
          .join(' ');
        const description = [job.job_description, job.qualifications, job.preferred_qualifications]
          .filter(Boolean)
          .join('\n\n');
        seen.set(id, {
          id,
          company: job.organization?.name || job.company?.name || '',
          position: job.title || '',
          url: `https://career.rememberapp.co.kr/job/posting/${job.id}`,
          location: job.location?.name || job.address?.full_location || fallbackLocation,
          experience: job.career_period || '',
          ...(description ? { description } : {}),
        });
      }
    }

    if (failed === activeQueries.length && firstError) {
      return { jobs: [], error: firstError };
    }
    return { jobs: [...seen.values()] };
  } catch (error) {
    return { jobs: [], error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * @returns {Promise<CrawlResult>}
 */
export async function crawlJobKorea() {
  try {
    const harvest = await collectJobKoreaDiscovery(fetch, {
      today: kstDate(new Date()),
      budget: 40,
    });
    return {
      jobs: harvest.postings.map((posting) => ({
        id: posting.id,
        company: posting.company,
        position: posting.title,
        url: posting.url,
        location: posting.location || '',
        experience: posting.career || '',
        description: posting.description,
      })),
    };
  } catch (error) {
    return { jobs: [], error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * @returns {Promise<CrawlResult>}
 */
export async function crawlJumpit() {
  try {
    const harvest = await collectJumpit(fetch, { today: kstDate(new Date()), budget: 40 });
    return {
      jobs: harvest.postings.map((posting) => ({
        id: posting.id,
        company: posting.company,
        position: posting.title,
        url: posting.url,
        location: posting.location || '',
        experience: posting.career || '',
        description: posting.description,
      })),
    };
  } catch (error) {
    return { jobs: [], error: error instanceof Error ? error.message : String(error) };
  }
}
