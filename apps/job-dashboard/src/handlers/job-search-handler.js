import { BaseHandler } from './base-handler.js';
import { ExternalServiceError, normalizeError } from '@resume/shared/errors';
import { DEFAULT_USER_AGENT } from '@resume/shared/ua';
import { canonicalizeJobUrl } from '../job-url-canonicalization.js';
import { interleaveJobsByKeyword } from '../workflows/application/keyword-merge.js';
import { loadMatchingConfig } from '../workflows/application/matching-config.js';
import { DEFAULT_KEYWORDS } from './auto-apply/db-helpers.js';
import { calculateMatchScore } from './auto-apply/match-scoring.js';

const MAX_SEARCH_KEYWORDS = 20;

/**
 * @typedef {{
 *   prepare(query: string): {
 *     bind(...values: unknown[]): {
 *       run(): Promise<{ meta?: { changes?: number } }>;
 *     };
 *     all?: () => Promise<{ results?: Array<Record<string, unknown>> }>;
 *     first?: () => Promise<{ value?: unknown } | null>;
 *   };
 * }} JobSearchDb
 *
 * @typedef {{
 *   JOB_DB?: JobSearchDb;
 *   [key: string]: unknown;
 * }} JobSearchEnv
 *
 * @typedef {{
 *   id?: string | number;
 *   company?: { name?: string };
 *   company_name?: string;
 *   position?: { title?: string };
 *   title?: string;
 *   address?: { full_location?: string; location?: string };
 *   location?: string | null;
 *   matching_score?: number | string;
 *   matchingScore?: number | string;
 *   [key: string]: unknown;
 * }} WantedJob
 */

/**
 * Handler for job search operations.
 * Fetches jobs from Wanted API and stores them in D1.
 * @extends {BaseHandler<JobSearchEnv>}
 */
export class JobSearchHandler extends BaseHandler {
  /**
   * Trigger job search with keywords and store results in D1
   * @param {Request} request
   * @returns {Promise<Response>}
   */
  async triggerJobSearch(request) {
    const body = await request.json().catch(() => ({}));
    const { keywords = DEFAULT_KEYWORDS, minScore, limit = 100, maxPerKeyword = 20 } = body;

    const keywordList = (Array.isArray(keywords) ? keywords : String(keywords).split(','))
      .filter((keyword) => typeof keyword === 'string')
      .map((keyword) => keyword.trim())
      .filter(Boolean);

    const cleanedKeywords = [...new Set(keywordList)].slice(0, MAX_SEARCH_KEYWORDS);
    const activeKeywords = cleanedKeywords.length > 0 ? cleanedKeywords : DEFAULT_KEYWORDS;
    const effectiveMinScore =
      minScore !== undefined && minScore !== null && minScore !== ''
        ? Math.max(0, Math.min(100, Number(minScore) || 0))
        : 0;
    const db = this.env?.JOB_DB;

    if (!db) {
      return this.jsonResponse({ success: false, error: 'Database not configured' }, 503);
    }

    try {
      const now = new Date().toISOString();
      const maxTotal = Math.max(1, Math.min(parseInt(String(limit)) || 100, 200));
      const perKeyword = Math.max(1, Math.min(parseInt(String(maxPerKeyword)) || 20, 20));

      /** @type {Array<Array<{ id: string; keyword: string; job: WantedJob }>>} */
      const perKeywordLists = [];
      /** @type {string[]} */
      const failedKeywords = [];

      for (const keyword of activeKeywords) {
        const wantedJobs = await this.fetchWantedJobs(keyword, { limit: perKeyword }).catch(
          () => null
        );
        if (wantedJobs === null) {
          failedKeywords.push(keyword);
          continue;
        }
        /** @type {Array<{ id: string; keyword: string; job: WantedJob }>} */
        const list = [];
        const seenInKeyword = new Set();
        for (const job of wantedJobs) {
          const jobId = job?.id;
          if (!jobId) continue;
          const id = `wanted:${jobId}`;
          if (seenInKeyword.has(id)) continue;
          seenInKeyword.add(id);
          list.push({ id, keyword, job });
        }
        if (list.length > 0) perKeywordLists.push(list);
      }

      const details = {
        keywords: activeKeywords,
        maxTotal,
        minScore: effectiveMinScore,
        failedKeywords,
      };
      if (failedKeywords.length === activeKeywords.length) {
        return this.jsonResponse(
          {
            success: false,
            status: 'failed',
            error: 'Wanted search failed for every keyword',
            totalFetched: 0,
            inserted: 0,
            details,
          },
          502
        );
      }

      const merged = interleaveJobsByKeyword(perKeywordLists).slice(0, maxTotal);
      const matchingConfig = effectiveMinScore > 0 ? await loadMatchingConfig(this.env) : null;

      let inserted = 0;
      let filteredOut = 0;
      for (const item of merged) {
        const job = item.job;
        const jobId = String(job.id);

        const company = String(job.company?.name || job.company_name || job.company || 'Unknown');
        const position = String(job.position?.title || job.position || job.title || 'Unknown');
        const location =
          job.address?.full_location || job.address?.location || job.location || null;

        const appId = `wanted_${jobId}`;
        const sourceUrl = `https://www.wanted.co.kr/wd/${jobId}`;
        const rawProviderScore = job.matching_score ?? job.matchingScore;
        const matchScore =
          rawProviderScore !== undefined && rawProviderScore !== null && rawProviderScore !== ''
            ? Math.max(0, Math.min(100, parseInt(String(rawProviderScore)) || 0))
            : matchingConfig
              ? calculateMatchScore({ company, position, location: location || '' }, matchingConfig)
              : 0;
        if (effectiveMinScore > 0 && matchScore < effectiveMinScore) {
          filteredOut += 1;
          continue;
        }
        const notes = `keyword=${item.keyword}; minScore=${effectiveMinScore}`;

        const result = await db
          .prepare(
            'INSERT OR IGNORE INTO applications (id, job_id, source, source_url, canonical_url, position, company, location, match_score, status, priority, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .bind(
            appId,
            jobId,
            'wanted',
            sourceUrl,
            canonicalizeJobUrl(sourceUrl),
            position,
            company,
            location,
            matchScore,
            'saved',
            'medium',
            notes,
            now,
            now
          )
          .run();

        const changes = result?.meta?.changes || 0;
        inserted += changes;

        if (changes > 0) {
          await db
            .prepare(
              'INSERT INTO application_timeline (application_id, status, note, timestamp) VALUES (?, ?, ?, ?)'
            )
            .bind(appId, 'saved', 'Imported from Wanted API (Direct)', now)
            .run();
        }
      }

      return this.jsonResponse({
        success: true,
        status: failedKeywords.length ? 'partial' : 'completed',
        message: failedKeywords.length
          ? 'Job search completed for some keywords'
          : 'Job search completed successfully',
        totalFetched: merged.length,
        inserted,
        filteredOut,
        details,
      });
    } catch (error) {
      const normalized = normalizeError(error, {
        handler: 'JobSearchHandler',
        action: 'triggerJobSearch',
      });
      console.error('Job search failed:', normalized);
      return this.jsonResponse({ success: false, error: normalized.message }, 500);
    }
  }

  /**
   * Fetch jobs from Wanted API
   * @param {string} keyword - Search keyword
   * @param {{ limit?: number, offset?: number }} [options] - Options
   * @returns {Promise<Array<WantedJob>>}
   */
  async fetchWantedJobs(keyword, { limit = 20, offset = 0 } = {}) {
    const queryParams = new URLSearchParams({
      country: 'kr',
      query: keyword,
      limit: String(Math.min(limit, 20)),
      offset: String(offset),
      locations: 'all',
      sort: 'job.latest_order',
    });

    const response = await fetch(
      `https://www.wanted.co.kr/api/chaos/search/v1/position?${queryParams.toString()}`,
      {
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(10000),
      }
    );

    if (!response.ok) {
      throw new ExternalServiceError('Wanted search request failed', {
        service: 'wanted',
        statusCode: response.status,
      });
    }

    const payload = await response.json();
    if (!Array.isArray(payload?.data)) {
      throw new ExternalServiceError('Wanted search response has no job list', {
        service: 'wanted',
      });
    }
    const jobs = payload.data.filter(
      (/** @type {WantedJob | null} */ job) =>
        (typeof job?.id === 'number' && job.id > 0) ||
        (typeof job?.id === 'string' && job.id.trim() !== '')
    );
    if (payload.data.length && !jobs.length) {
      throw new ExternalServiceError('Wanted search response has no job IDs', {
        service: 'wanted',
      });
    }
    return jobs;
  }
}
