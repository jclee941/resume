import { BaseHandler } from './base-handler.js';
import { ExternalServiceError, normalizeError } from '@resume/shared/errors';
import { canonicalizeJobUrl } from '../job-url-canonicalization.js';

/**
 * @typedef {{
 *   prepare(query: string): {
 *     bind(...values: unknown[]): {
 *       run(): Promise<{ meta?: { changes?: number } }>;
 *     };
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
    const {
      keywords = '정보보안,보안 엔지니어,보안 인프라,방화벽,SIEM',
      minScore = 70,
      limit = 30,
      maxPerKeyword = 10,
    } = body;

    const keywordList = (Array.isArray(keywords) ? keywords : String(keywords).split(','))
      .filter((keyword) => typeof keyword === 'string')
      .map((keyword) => keyword.trim())
      .filter(Boolean);

    const cleanedKeywords = keywordList.length ? keywordList.slice(0, 5) : ['DevOps'];
    const db = this.env?.JOB_DB;

    if (!db) {
      return this.jsonResponse({ success: false, error: 'Database not configured' }, 503);
    }

    try {
      const now = new Date().toISOString();
      const maxTotal = Math.max(1, Math.min(parseInt(String(limit)) || 30, 100));
      const perKeyword = Math.max(1, Math.min(parseInt(String(maxPerKeyword)) || 10, 25));

      const jobs = [];
      const seen = new Set();
      const failedKeywords = [];

      for (const keyword of cleanedKeywords) {
        const wantedJobs = await this.fetchWantedJobs(keyword, { limit: perKeyword }).catch(
          () => null
        );
        if (wantedJobs === null) {
          failedKeywords.push(keyword);
          continue;
        }
        for (const job of wantedJobs) {
          const jobId = job?.id;
          if (!jobId) continue;
          const key = `wanted:${jobId}`;
          if (seen.has(key)) continue;
          seen.add(key);
          jobs.push({ keyword, job });
          if (jobs.length >= maxTotal) break;
        }
        if (jobs.length >= maxTotal) break;
      }

      const details = { keywords: cleanedKeywords, maxTotal, failedKeywords };
      if (failedKeywords.length === cleanedKeywords.length) {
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

      let inserted = 0;
      for (const item of jobs) {
        const job = item.job;
        const jobId = String(job.id);

        const company = job.company?.name || job.company_name || job.company || 'Unknown';
        const position = job.position?.title || job.position || job.title || 'Unknown';
        const location =
          job.address?.full_location || job.address?.location || job.location || null;

        const appId = `wanted_${jobId}`;
        const sourceUrl = `https://www.wanted.co.kr/wd/${jobId}`;
        const matchScoreRaw = job.matching_score ?? job.matchingScore ?? 0;
        const matchScore = Math.max(0, Math.min(100, parseInt(String(matchScoreRaw)) || 0));
        const notes = `keyword=${item.keyword}; minScore=${minScore}`;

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
        totalFetched: jobs.length,
        inserted,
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
  async fetchWantedJobs(keyword, { limit = 10, offset = 0 } = {}) {
    const queryParams = new URLSearchParams({
      country: 'kr',
      query: keyword,
      limit: String(limit),
      offset: String(offset),
      years: '-1',
      locations: 'all',
      job_sort: 'job.latest_order',
    });

    const response = await fetch(`https://www.wanted.co.kr/api/v4/jobs?${queryParams.toString()}`, {
      signal: AbortSignal.timeout(10000),
    });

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
