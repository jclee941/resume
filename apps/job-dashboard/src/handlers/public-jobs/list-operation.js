import { jsonResponse } from '../../middleware/cors.js';
import { PUBLIC_JOB_SOURCES } from '../../services/public-jobs/collect.js';

export const DISCOVERED_JOB_STATUSES = /** @type {const} */ ([
  'new',
  'recommended',
  'saved',
  'applied',
  'dismissed',
  'ineligible',
]);

export const DISCOVERED_JOB_SOURCES = /** @type {const} */ ([
  ...PUBLIC_JOB_SOURCES,
  'wanted',
  'remember',
  'linkedin',
]);

const DEFAULT_ACTIVE_STATUSES = ['new', 'recommended'];
const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;

/**
 * @typedef {{
 *   prepare(sql: string): {
 *     bind(...values: unknown[]): {
 *       all(): Promise<{ results?: Array<Record<string, unknown>> }>;
 *       first(): Promise<Record<string, unknown> | null>;
 *       run(): Promise<{ meta?: { changes?: number } }>;
 *     };
 *   };
 * }} DiscoveredJobsDb
 *
 * @typedef {{ JOB_DB?: DiscoveredJobsDb }} DiscoveredJobsEnv
 */

/**
 * @param {unknown} raw
 * @returns {string[]}
 */
function parseTerms(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

/**
 * @param {unknown} rawUrl
 * @returns {string | null}
 */
function safeHttpUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/**
 * @param {string} value
 * @returns {string}
 */
function escapeLike(value) {
  return value.replace(/[\\%_]/g, '\\$&');
}

/**
 * @param {DiscoveredJobsEnv} env
 * @param {Request} request
 * @returns {Promise<Response>}
 */
export async function handleListDiscoveredJobs(env, request) {
  const db = env?.JOB_DB;
  if (!db) return jsonResponse({ success: false, error: 'Database not configured' }, 503);

  const params = new URL(request.url).searchParams;
  const source = (params.get('source') || '').trim();
  const statusParam = (params.get('status') || '').trim();
  const q = (params.get('q') || '').trim();
  const minScoreRaw = params.get('minScore');
  const openOnlyRaw = params.get('openOnly');
  const limitRaw = params.get('limit');
  const offsetRaw = params.get('offset');

  if (source) {
    const allowedSources = /** @type {readonly string[]} */ (DISCOVERED_JOB_SOURCES);
    if (!allowedSources.includes(source)) {
      return jsonResponse(
        {
          success: false,
          error: `source must be one of ${DISCOVERED_JOB_SOURCES.join(', ')}`,
        },
        400
      );
    }
  }

  let minScore = null;
  if (minScoreRaw !== null && minScoreRaw !== '') {
    const parsed = Number(minScoreRaw);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
      return jsonResponse(
        { success: false, error: 'minScore must be a number between 0 and 100' },
        400
      );
    }
    minScore = parsed;
  }

  if (
    openOnlyRaw !== null &&
    openOnlyRaw !== '' &&
    openOnlyRaw !== 'true' &&
    openOnlyRaw !== 'false'
  ) {
    return jsonResponse({ success: false, error: 'openOnly must be true or false' }, 400);
  }
  const openOnly = openOnlyRaw !== 'false';

  let limit = DEFAULT_LIMIT;
  if (limitRaw !== null && limitRaw !== '') {
    const parsed = Number(limitRaw);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_LIMIT) {
      return jsonResponse(
        { success: false, error: `limit must be an integer between 1 and ${MAX_LIMIT}` },
        400
      );
    }
    limit = parsed;
  }

  let offset = 0;
  if (offsetRaw !== null && offsetRaw !== '') {
    const parsed = Number(offsetRaw);
    if (!Number.isInteger(parsed) || parsed < 0) {
      return jsonResponse({ success: false, error: 'offset must be a non-negative integer' }, 400);
    }
    offset = parsed;
  }

  /** @type {string[]} */
  const conditions = ['1 = 1'];
  /** @type {unknown[]} */
  const bindings = [];

  if (source) {
    conditions.push('source = ?');
    bindings.push(source);
  }
  if (statusParam && statusParam !== 'all') {
    const allowed = /** @type {readonly string[]} */ (DISCOVERED_JOB_STATUSES);
    if (!allowed.includes(statusParam)) {
      return jsonResponse(
        {
          success: false,
          error: `status must be all or one of ${DISCOVERED_JOB_STATUSES.join(', ')}`,
        },
        400
      );
    }
    conditions.push('status = ?');
    bindings.push(statusParam);
  } else if (!statusParam) {
    conditions.push(`status IN (${DEFAULT_ACTIVE_STATUSES.map(() => '?').join(', ')})`);
    bindings.push(...DEFAULT_ACTIVE_STATUSES);
  }

  if (minScore !== null) {
    conditions.push('match_score >= ?');
    bindings.push(minScore);
  }

  if (openOnly) {
    conditions.push(
      "(expires_at IS NULL OR trim(expires_at) = '' OR datetime(expires_at) IS NULL OR (length(trim(expires_at)) = 10 AND trim(expires_at) >= date('now', '+9 hours')) OR (length(trim(expires_at)) != 10 AND datetime(expires_at) >= datetime('now')))"
    );
  }

  if (q) {
    const pattern = `%${escapeLike(q)}%`;
    conditions.push(
      "(position LIKE ? ESCAPE '\\' OR company LIKE ? ESCAPE '\\' OR COALESCE(description, '') LIKE ? ESCAPE '\\' OR COALESCE(location, '') LIKE ? ESCAPE '\\')"
    );
    bindings.push(pattern, pattern, pattern, pattern);
  }

  const whereClause = conditions.join(' AND ');
  const listSql = `SELECT id, source, source_url, position, company, location, description, tech_stack, experience_level, match_score, status, crawled_at, expires_at, created_at, updated_at
    FROM job_search_results WHERE ${whereClause}
    ORDER BY match_score DESC, updated_at DESC
    LIMIT ? OFFSET ?`;
  const countSql = `SELECT COUNT(*) AS count FROM job_search_results WHERE ${whereClause}`;
  const bySourceSql = `SELECT source, COUNT(*) AS count FROM job_search_results WHERE ${whereClause} GROUP BY source ORDER BY count DESC`;

  const [listResult, countRow, sourceResult] = await Promise.all([
    db
      .prepare(listSql)
      .bind(...bindings, limit, offset)
      .all(),
    db
      .prepare(countSql)
      .bind(...bindings)
      .first(),
    db
      .prepare(bySourceSql)
      .bind(...bindings)
      .all(),
  ]);

  const jobs = (listResult.results || []).map((row) => ({
    id: String(row.id || ''),
    source: String(row.source || ''),
    sourceUrl: safeHttpUrl(row.source_url),
    position: String(row.position || ''),
    company: String(row.company || ''),
    location: row.location ? String(row.location) : null,
    description: row.description ? String(row.description) : '',
    terms: parseTerms(row.tech_stack),
    career: row.experience_level ? String(row.experience_level) : null,
    matchScore: Number(row.match_score) || 0,
    status: String(row.status || 'new'),
    crawledAt: row.crawled_at ? String(row.crawled_at) : null,
    expiresAt: row.expires_at ? String(row.expires_at) : null,
  }));

  /** @type {Record<string, number>} */
  const bySource = {};
  for (const row of sourceResult.results || []) {
    if (row.source) bySource[String(row.source)] = Number(row.count) || 0;
  }

  return jsonResponse({
    success: true,
    total: Number(countRow?.count) || jobs.length,
    limit,
    offset,
    bySource,
    jobs,
  });
}

/**
 * @param {DiscoveredJobsEnv} env
 * @param {Request} request
 * @param {string} id
 * @returns {Promise<Response>}
 */
export async function handleUpdateDiscoveredJobStatus(env, request, id) {
  const db = env?.JOB_DB;
  if (!db) return jsonResponse({ success: false, error: 'Database not configured' }, 503);

  let decodedId;
  try {
    decodedId = decodeURIComponent(String(id || '')).trim();
  } catch {
    return jsonResponse({ success: false, error: 'Invalid job id encoding' }, 400);
  }
  if (!decodedId) return jsonResponse({ success: false, error: 'Job id is required' }, 400);

  /** @type {{ status?: unknown }} */
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ success: false, error: 'Invalid JSON' }, 400);
  }

  const status = typeof body?.status === 'string' ? body.status.trim() : '';
  const allowed = /** @type {readonly string[]} */ (DISCOVERED_JOB_STATUSES);
  if (!allowed.includes(status)) {
    return jsonResponse(
      {
        success: false,
        error: `status must be one of ${DISCOVERED_JOB_STATUSES.join(', ')}`,
      },
      400
    );
  }

  const result = /** @type {{ meta?: { changes?: number }; changes?: number } | null} */ (
    await db
      .prepare(
        "UPDATE job_search_results SET status = ?, updated_at = datetime('now') WHERE id = ?"
      )
      .bind(status, decodedId)
      .run()
  );

  const changes = result?.meta?.changes ?? result?.changes ?? 0;
  if (!changes) {
    return jsonResponse({ success: false, error: 'Discovered job not found' }, 404);
  }

  return jsonResponse({ success: true, id: decodedId, status });
}
