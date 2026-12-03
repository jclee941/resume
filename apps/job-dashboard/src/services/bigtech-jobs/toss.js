import { fetchText } from '../public-jobs/text.js';
import { harvest, tryDeadline } from './common.js';
import { optionalText, parseObject, rows } from './payload.js';

const TOSS_JOBS_URL = 'https://api-public.toss.im/api/v3/ipd-eggnog/career/jobs';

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
 * @param {unknown[]} metadata
 * @param {RegExp} pattern
 * @returns {string | null}
 */
function metadataValue(metadata, pattern) {
  for (const entry of metadata) {
    const item = record(entry);
    const name = optionalText(item.name);
    if (!name || !pattern.test(name)) continue;
    const value = item.value;
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (Array.isArray(value)) {
      const joined = value.map(optionalText).filter(Boolean).join(', ');
      if (joined) return joined;
    }
  }
  return null;
}

/**
 * @param {import('../public-jobs/text.js').Fetcher} fetcher
 * @param {import('./common.js').Options} options
 * @returns {Promise<import('./common.js').Harvest>}
 */
export async function collectToss(fetcher, options) {
  const payload = parseObject(await fetchText(fetcher, TOSS_JOBS_URL));
  const list = rows(payload.success, 'toss');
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
    if (!id || !title) continue;
    const metadata = Array.isArray(job.metadata) ? job.metadata : [];
    const company =
      metadataValue(metadata, /소속\s*자회사/) || optionalText(job.company_name) || '토스';
    const description =
      metadataValue(metadata, /Job Description/i) || optionalText(job.content) || '';
    const rawDeadline =
      optionalText(job.application_deadline) ||
      metadataValue(metadata, /서류접수\s*마감일|마감\s*일자/);
    const career = metadataValue(metadata, /세부\s*포지션\s*명/);
    const locObj = record(job.location);
    const location = optionalText(locObj.name) || optionalText(job.location) || 'Seoul';
    candidates.push({
      id,
      url:
        optionalText(job.absolute_url) ||
        `https://toss.im/career/job-detail?gh_jid=${encodeURIComponent(id)}`,
      title,
      company,
      location,
      description,
      career,
      deadline: tryDeadline(rawDeadline),
    });
  }
  return harvest('toss', candidates, options);
}
