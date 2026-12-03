import { fetchText } from '../public-jobs/text.js';
import { harvest } from './common.js';
import { optionalText, parseObject, rows } from './payload.js';

const ORIGIN = 'https://boards-api.greenhouse.io';

/**
 * @param {unknown} value
 * @returns {Record<string, unknown>}
 */
function record(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : {};
}

/**
 * @param {'coupang' | 'krafton'} source
 * @param {string} boardToken
 * @param {string} defaultCompany
 * @param {import('../public-jobs/text.js').Fetcher} fetcher
 * @param {import('./common.js').Options} options
 * @returns {Promise<import('./common.js').Harvest>}
 */
export async function collectGreenhouseBoard(source, boardToken, defaultCompany, fetcher, options) {
  const url = `${ORIGIN}/v1/boards/${encodeURIComponent(boardToken)}/jobs?content=true`;
  const payload = parseObject(await fetchText(fetcher, url));
  const list = rows(payload.jobs, source);
  /** @type {import('./common.js').Candidate[]} */
  const candidates = [];
  for (const entry of list) {
    const job = record(entry);
    const rawId = job.id;
    const id =
      typeof rawId === 'number' && Number.isFinite(rawId)
        ? String(rawId)
        : optionalText(rawId) || '';
    const title = optionalText(job.title);
    const jobUrl = optionalText(job.absolute_url);
    if (!id || !title || !jobUrl) continue;
    const locObj = record(job.location);
    const location = optionalText(locObj.name) || optionalText(job.location) || '';
    candidates.push({
      id,
      url: jobUrl,
      title,
      company: optionalText(job.company_name) || defaultCompany,
      location,
      description: optionalText(job.content) || '',
      deadline: null,
    });
  }
  return harvest(source, candidates, options);
}

/**
 * @param {import('../public-jobs/text.js').Fetcher} fetcher
 * @param {import('./common.js').Options} options
 * @returns {Promise<import('./common.js').Harvest>}
 */
export function collectCoupang(fetcher, options) {
  return collectGreenhouseBoard('coupang', 'coupang', 'Coupang', fetcher, options);
}

/**
 * @param {import('../public-jobs/text.js').Fetcher} fetcher
 * @param {import('./common.js').Options} options
 * @returns {Promise<import('./common.js').Harvest>}
 */
export function collectKrafton(fetcher, options) {
  return collectGreenhouseBoard('krafton', 'krafton', 'Krafton', fetcher, options);
}
