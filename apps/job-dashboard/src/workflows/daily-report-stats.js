/**
 * @typedef {{
 *   first(): Promise<Record<string, number | null> | null>;
 *   all(): Promise<{ results?: Array<{ platform: string; count: number; success: number }> }>;
 * }} D1StatementLike
 *
 * @typedef {{
 *   prepare(query: string): { bind(...values: unknown[]): D1StatementLike };
 * }} D1DatabaseLike
 */

/**
 * @typedef {Object} DailyReportEnv
 * @property {D1DatabaseLike} JOB_DB
 */

/**
 * Every query binds the report date (YYYY-MM-DD) as ?1, so a report generated
 * for a past date covers that date's window instead of the days before "now".
 * @param {string} [type]
 * @returns {string}
 */
function getReportWindow(type) {
  const start = type === 'weekly' ? "date(?1, '-7 days')" : "date(?1, '-1 day')";
  return `date(created_at) >= ${start} AND date(created_at) <= date(?1)`;
}

/**
 * @param {DailyReportEnv} env
 * @param {string} type
 * @param {string} reportDate - YYYY-MM-DD date the report covers.
 */
export async function getApplicationStats(env, type, reportDate) {
  const stats = await env.JOB_DB.prepare(
    `
      SELECT 
        COUNT(*) as total,
        SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pending,
        SUM(CASE WHEN status = 'saved' THEN 1 ELSE 0 END) as saved,
        SUM(CASE WHEN status = 'applied' THEN 1 ELSE 0 END) as applied,
        SUM(CASE WHEN status = 'viewed' THEN 1 ELSE 0 END) as viewed,
        SUM(CASE WHEN status = 'in_progress' THEN 1 ELSE 0 END) as in_progress,
        SUM(CASE WHEN status = 'interview' THEN 1 ELSE 0 END) as interview,
        SUM(CASE WHEN status = 'offer' THEN 1 ELSE 0 END) as offer,
        SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) as rejected,
        SUM(CASE WHEN status = 'withdrawn' THEN 1 ELSE 0 END) as withdrawn,
        SUM(CASE WHEN status = 'expired' THEN 1 ELSE 0 END) as expired
      FROM applications
      WHERE ${getReportWindow(type)}
    `
  )
    .bind(reportDate)
    .first();

  return {
    total: stats?.total || 0,
    pending: stats?.pending || 0,
    saved: stats?.saved || 0,
    applied: stats?.applied || 0,
    viewed: stats?.viewed || 0,
    in_progress: stats?.in_progress || 0,
    interview: stats?.interview || 0,
    offer: stats?.offer || 0,
    rejected: stats?.rejected || 0,
    withdrawn: stats?.withdrawn || 0,
    expired: stats?.expired || 0,
  };
}

/**
 * @param {DailyReportEnv} env
 * @param {string} type
 * @param {string} reportDate - YYYY-MM-DD date the report covers.
 * @returns {Promise<Record<string, { count: number; success: number; rate: string | number }>>}
 */
export async function getPlatformStats(env, type, reportDate) {
  const results = await env.JOB_DB.prepare(
    `
      SELECT 
        source AS platform,
        COUNT(*) as count,
        SUM(CASE WHEN status IN ('in_progress', 'interview', 'offer') THEN 1 ELSE 0 END) as success
      FROM applications
      WHERE ${getReportWindow(type)}
      GROUP BY source
      ORDER BY count DESC
    `
  )
    .bind(reportDate)
    .all();

  /** @type {Record<string, { count: number; success: number; rate: string | number }>} */
  const platforms = {};
  for (const row of results.results || []) {
    platforms[row.platform] = {
      count: row.count,
      success: row.success,
      rate: row.count > 0 ? ((row.success / row.count) * 100).toFixed(1) : 0,
    };
  }

  return platforms;
}

/**
 * @param {DailyReportEnv} env
 * @param {string} type
 * @param {string} reportDate - YYYY-MM-DD date the report covers.
 */
export async function getSearchStats(env, type, reportDate) {
  const stats = await env.JOB_DB.prepare(
    `
      SELECT 
        COUNT(*) as total_jobs,
        AVG(match_score) as avg_score,
        MAX(match_score) as max_score
      FROM job_search_results
      WHERE ${getReportWindow(type)}
    `
  )
    .bind(reportDate)
    .first();

  return {
    totalJobs: stats?.total_jobs || 0,
    avgScore: Math.round(stats?.avg_score || 0),
    maxScore: stats?.max_score || 0,
  };
}

/**
 * @param {DailyReportEnv} env
 * @param {{ total: number }} currentStats
 * @param {string} type
 * @param {string} reportDate - YYYY-MM-DD date the report covers.
 */
export async function calculateTrends(env, currentStats, type, reportDate) {
  const [from, to] = type === 'weekly' ? ["'-14 days'", "'-7 days'"] : ["'-2 days'", "'-1 day'"];

  const prevStats = await env.JOB_DB.prepare(
    `
      SELECT COUNT(*) as total
      FROM applications
      WHERE date(created_at) BETWEEN date(?1, ${from}) AND date(?1, ${to})
    `
  )
    .bind(reportDate)
    .first();

  const prev = prevStats?.total || 0;
  const current = currentStats.total;

  let trend = 'stable';
  let change = 0;

  if (prev > 0) {
    change = ((current - prev) / prev) * 100;
    if (change > 10) trend = 'up';
    else if (change < -10) trend = 'down';
  }

  return {
    trend,
    change: Math.round(change),
    previous: prev,
    current,
  };
}
