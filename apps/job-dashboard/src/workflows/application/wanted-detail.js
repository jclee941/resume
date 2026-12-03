import { DEFAULT_USER_AGENT } from '@resume/shared/ua';

export const WANTED_DETAIL_LIMIT = 250;
export const WANTED_DETAIL_CONCURRENCY = 4;
export const WANTED_DETAIL_TEXT_CHARS = 1200;
export const WANTED_DETAIL_TIMEOUT_MS = 15_000;
const SECTION_CLIP_CAPS = /** @type {const} */ ([400, 480, 320]);

/** Annual-to values at or above this mean "no upper bound" on Wanted. */
const OPEN_ENDED_ANNUAL_TO = 50;
const WANTED_ID_PREFIX = 'wanted-';

/**
 * @typedef {import('./platforms.js').PlatformJob} PlatformJob
 * @typedef {{
 *   annual_from?: number | null;
 *   annual_to?: number | null;
 * }} WantedExperienceRange
 * @typedef {{
 *   main_tasks?: string;
 *   requirements?: string;
 *   preferred_points?: string;
 * }} WantedApiDetail
 * @typedef {{
 *   location?: string | null;
 *   full_location?: string | null;
 * }} WantedApiAddress
 * @typedef {WantedExperienceRange & {
 *   detail?: WantedApiDetail;
 *   address?: WantedApiAddress | null;
 *   is_remote?: boolean;
 *   skill_tags?: Array<{ title?: string }>;
 * }} WantedApiJobDetail
 */

/**
 * Formats Wanted's annual range in the shapes match-scoring parses
 * ("3-5년", "3년 이상"). Returns '' when the range is unknown.
 * @param {WantedExperienceRange} range
 * @returns {string}
 */
export function formatWantedExperience(range) {
  const from = range.annual_from;
  const to = range.annual_to;
  if (typeof from !== 'number' || !Number.isFinite(from)) return '';
  if (typeof to !== 'number' || !Number.isFinite(to) || to >= OPEN_ENDED_ANNUAL_TO) {
    return `${from}년 이상`;
  }
  return to === from ? `${from}년` : `${from}-${to}년`;
}

/**
 * @param {WantedApiJobDetail | undefined} jobDetail
 * @returns {string}
 */
function buildWantedDescription(jobDetail) {
  const detail = jobDetail?.detail;
  const skills = Array.isArray(jobDetail?.skill_tags)
    ? jobDetail.skill_tags
        .map((tag) => (typeof tag?.title === 'string' ? tag.title.trim() : ''))
        .filter(Boolean)
    : [];
  const cleaned = [detail?.main_tasks, detail?.requirements, detail?.preferred_points].map(
    (section) =>
      typeof section === 'string'
        ? section
            .replace(/\r\n?/g, '\n')
            .replace(/[ \t]+/g, ' ')
            .replace(/\n{2,}/g, '\n')
            .trim()
        : ''
  );
  const joined = cleaned.filter(Boolean).join('\n');
  const body =
    joined.length <= WANTED_DETAIL_TEXT_CHARS
      ? joined
      : cleaned
          .map((section, index) => section.slice(0, SECTION_CLIP_CAPS[index]).trim())
          .filter(Boolean)
          .join('\n');
  if (skills.length === 0) return body;
  const skillLine = `스킬: ${skills.join(', ')}`;
  return body ? `${body}\n${skillLine}` : skillLine;
}

/**
 * Formats Wanted's detail address without duplicating the city/province already present
 * in `full_location`, and preserves remote work flags for location matching.
 * @param {WantedApiJobDetail | undefined} detail
 * @returns {string}
 */
export function formatWantedLocation(detail) {
  const shortLoc =
    typeof detail?.address?.location === 'string' ? detail.address.location.trim() : '';
  const fullLoc =
    typeof detail?.address?.full_location === 'string' ? detail.address.full_location.trim() : '';
  const base =
    fullLoc && shortLoc
      ? fullLoc.includes(shortLoc)
        ? fullLoc
        : `${shortLoc} ${fullLoc}`
      : fullLoc || shortLoc;
  if (detail?.is_remote === true && !/remote/i.test(base)) {
    return base ? `${base} remote` : 'remote';
  }
  return base;
}

/**
 * @param {string} session
 * @param {PlatformJob} job
 * @returns {Promise<PlatformJob>}
 */
async function enrichWantedJob(session, job) {
  const rawId = job.id.slice(WANTED_ID_PREFIX.length);
  const response = await fetch(`https://www.wanted.co.kr/api/v4/jobs/${rawId}`, {
    headers: { Cookie: session, 'User-Agent': DEFAULT_USER_AGENT },
    signal: AbortSignal.timeout(WANTED_DETAIL_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Wanted detail error: ${response.status}`);
  /** @type {{ job?: WantedApiJobDetail }} */
  const data = await response.json();
  return {
    ...job,
    location: formatWantedLocation(data.job) || job.location,
    description: buildWantedDescription(data.job) || job.description,
    experience: formatWantedExperience(data.job || {}) || job.experience,
  };
}

/**
 * Fills description and experience from each job's detail endpoint, because
 * the list endpoint carries neither. Only the first `limit` jobs are fetched,
 * `concurrency` at a time; a failing detail request keeps the list job.
 * @param {string} session
 * @param {PlatformJob[]} jobs
 * @param {{ limit?: number; concurrency?: number }} [options]
 * @returns {Promise<PlatformJob[]>}
 */
export async function enrichWantedJobs(session, jobs, options = {}) {
  const limit = options.limit ?? WANTED_DETAIL_LIMIT;
  const concurrency = options.concurrency ?? WANTED_DETAIL_CONCURRENCY;
  const enriched = jobs.slice();
  const total = Math.min(limit, jobs.length);
  let next = 0;

  async function worker() {
    while (next < total) {
      const index = next++;
      try {
        enriched[index] = await enrichWantedJob(session, jobs[index]);
      } catch (error) {
        console.warn(
          `[wanted-search] detail for ${jobs[index].id} failed: ${/** @type {Error} */ (error)?.message || error}`
        );
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, total) }, worker));
  return enriched;
}
