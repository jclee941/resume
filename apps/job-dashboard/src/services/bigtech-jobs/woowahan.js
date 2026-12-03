import { fetchText } from '../public-jobs/text.js';
import { harvest, tryDeadline } from './common.js';
import { count, object, optionalText, parseObject, rows } from './payload.js';

const ORIGIN = 'https://career.woowahan.com';
const PAGE_SIZE = 100;
const MAX_PAGES = 10;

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
 * @param {unknown} rawDate
 * @returns {string | null}
 */
function parseWoowahanDeadline(rawDate) {
  const value = optionalText(rawDate);
  if (!value || /^(?:2999|9999)/.test(value)) return null;
  return tryDeadline(value);
}

/**
 * @param {Record<string, unknown>} job
 * @returns {string | null}
 */
function formatCareer(job) {
  const min = Number(job.careerRestrictionMinYears);
  const max = Number(job.careerRestrictionMaxYears);
  if (Number.isFinite(min) && min > 0) {
    return Number.isFinite(max) && max > min && max < 50
      ? `경력 ${min}-${max}년`
      : `경력 ${min}년 이상`;
  }
  const careerType = record(job.careerType);
  return optionalText(careerType.codeName) || null;
}

/**
 * @param {import('../public-jobs/text.js').Fetcher} fetcher
 * @param {import('./common.js').Options} options
 * @returns {Promise<import('./common.js').Harvest>}
 */
export async function collectWoowahan(fetcher, options) {
  /** @type {unknown[]} */
  const all = [];
  let total = 1;
  for (let page = 0; all.length < total; page += 1) {
    if (page >= MAX_PAGES) break;
    const payload = parseObject(
      await fetchText(
        fetcher,
        `${ORIGIN}/w1/recruits?page=${page}&size=${PAGE_SIZE}&sort=updateDate%2Cdesc`
      )
    );
    const data = object(payload.data);
    const list = rows(data.list, 'woowahan');
    total = data.totalSize != null ? count(data.totalSize) : list.length;
    if (!list.length) break;
    all.push(...list);
  }
  /** @type {import('./common.js').Candidate[]} */
  const candidates = [];
  /** @type {Set<string>} */
  const seenIds = new Set();
  for (const entry of all) {
    const job = record(entry);
    const id = optionalText(job.recruitNumber);
    const title = optionalText(job.recruitName);
    if (!id || !title || seenIds.has(id)) continue;
    seenIds.add(id);
    const unlimited = job.isUnlimitedEndDate === true;
    candidates.push({
      id,
      url: `${ORIGIN}/recruitment/${encodeURIComponent(id)}/detail`,
      title,
      company: '우아한형제들',
      location: '서울',
      career: formatCareer(job),
      open: job.isHidden !== true && job.recruitDeleteYn !== 'Y',
      deadline: unlimited ? null : parseWoowahanDeadline(job.recruitEndDate),
    });
  }
  return harvest('woowahan', candidates, options, async (row) => {
    const payload = parseObject(
      await fetchText(fetcher, `${ORIGIN}/w1/recruits/${encodeURIComponent(row.id)}`)
    );
    const detail = object(payload.data);
    const content = [optionalText(detail.recruitSubTitle), optionalText(detail.recruitContents)]
      .filter(Boolean)
      .join('\n');
    return {
      ...row,
      description: content,
    };
  });
}
