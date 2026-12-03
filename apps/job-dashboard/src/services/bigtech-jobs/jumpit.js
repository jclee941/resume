import { fetchText } from '../public-jobs/text.js';
import { harvest, tryDeadline } from './common.js';
import { object, optionalText, parseObject, rows } from './payload.js';

const API_ORIGIN = 'https://jumpit-api.saramin.co.kr';
const WEB_ORIGIN = 'https://jumpit.saramin.co.kr';
const SECURITY_CATEGORY = '10';
const CATEGORY_PAGES = 3;
const SEARCH_KEYWORDS = Object.freeze(['보안', '방화벽', 'SIEM', '인프라']);
const KEYWORD_PAGES = 2;

/**
 * @param {string} value
 * @returns {string}
 */
function stripTags(value) {
  return value
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @param {number} min
 * @param {number} max
 * @returns {string | null}
 */
function formatCareer(min, max) {
  if (!Number.isFinite(min)) return null;
  if (min <= 0 && (!Number.isFinite(max) || max >= 20)) return '경력무관';
  if (Number.isFinite(max) && max > min && max < 50) return `경력 ${min}-${max}년`;
  return min > 0 ? `경력 ${min}년 이상` : null;
}

/**
 * @param {import('../public-jobs/text.js').Fetcher} fetcher
 * @param {URLSearchParams} params
 * @returns {Promise<{ positions: unknown[]; totalCount: number }>}
 */
async function readPage(fetcher, params) {
  const payload = parseObject(
    await fetchText(fetcher, `${API_ORIGIN}/api/positions?${params.toString()}`)
  );
  const result = object(payload.result);
  const positions = rows(result.positions, 'jumpit');
  const totalCount = Number(result.totalCount) || positions.length;
  return { positions, totalCount };
}

/**
 * @param {import('../public-jobs/text.js').Fetcher} fetcher
 * @param {import('./common.js').Options} options
 * @returns {Promise<import('./common.js').Harvest>}
 */
export async function collectJumpit(fetcher, options) {
  /** @type {Map<string, import('./common.js').Candidate>} */
  const byId = new Map();
  let queryErrors = 0;
  let totalQueries = 0;
  /** @type {unknown} */
  let firstError;

  /**
   * @param {Record<string, string>} baseParams
   * @param {number} maxPages
   */
  const pullSeries = async (baseParams, maxPages) => {
    totalQueries += 1;
    try {
      let seenInSeries = 0;
      for (let page = 1; page <= maxPages; page += 1) {
        const params = new URLSearchParams({
          page: String(page),
          sort: 'reg_dt',
          ...baseParams,
        });
        const { positions, totalCount } = await readPage(fetcher, params);
        if (positions.length === 0) break;
        seenInSeries += positions.length;
        for (const entry of positions) {
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
          const item = /** @type {Record<string, unknown>} */ (entry);
          const id =
            typeof item.id === 'number' && Number.isFinite(item.id)
              ? String(item.id)
              : optionalText(item.id) || '';
          if (!id || byId.has(id)) continue;
          const title = stripTags(optionalText(item.title) || '');
          if (!title) continue;
          const locations = Array.isArray(item.locations)
            ? item.locations.map(optionalText).filter(Boolean).join(', ')
            : optionalText(item.location) || '대한민국';
          const rawClosed = item.alwaysOpen === true ? null : optionalText(item.closedAt);
          byId.set(id, {
            id,
            url: `${WEB_ORIGIN}/position/${encodeURIComponent(id)}`,
            title,
            company: optionalText(item.companyName) || '',
            location: locations || '대한민국',
            career: formatCareer(Number(item.minCareer), Number(item.maxCareer)),
            deadline: tryDeadline(rawClosed),
          });
        }
        if (seenInSeries >= totalCount) break;
      }
    } catch (error) {
      queryErrors += 1;
      if (firstError === undefined) firstError = error;
    }
  };

  await pullSeries({ jobCategory: SECURITY_CATEGORY }, CATEGORY_PAGES);
  for (const keyword of SEARCH_KEYWORDS) {
    await pullSeries({ keyword }, KEYWORD_PAGES);
  }

  if (queryErrors === totalQueries && firstError !== undefined) {
    throw firstError;
  }

  const harvested = await harvest('jumpit', [...byId.values()], options, async (row) => {
    const payload = parseObject(
      await fetchText(fetcher, `${API_ORIGIN}/api/position/${encodeURIComponent(row.id)}`)
    );
    const detail = object(payload.result);
    const stacks = Array.isArray(detail.techStacks)
      ? detail.techStacks
          .map((entry) => optionalText(object(entry).stack))
          .filter(Boolean)
          .join(', ')
      : '';
    const workingPlaces = Array.isArray(detail.workingPlaces)
      ? detail.workingPlaces
          .map((place) => optionalText(object(place).address))
          .filter(Boolean)
          .join(', ')
      : '';
    const education = optionalText(detail.educationName);
    const description = [
      stacks ? `기술스택: ${stacks}` : '',
      education ? `학력: ${education}` : '',
      optionalText(detail.responsibility),
      optionalText(detail.qualifications),
      optionalText(detail.preferredRequirements),
    ]
      .filter(Boolean)
      .join('\n');
    const rawClosed = detail.alwaysOpen === true ? null : optionalText(detail.closedAt);
    const resolvedDeadline =
      detail.alwaysOpen === true
        ? null
        : rawClosed
          ? tryDeadline(rawClosed)
          : 'closedAt' in detail
            ? null
            : row.deadline;
    return {
      ...row,
      title: stripTags(optionalText(detail.title) || row.title),
      company: optionalText(detail.companyName) || row.company,
      location: workingPlaces || optionalText(detail.location) || row.location,
      career: formatCareer(Number(detail.minCareer), Number(detail.maxCareer)) || row.career,
      education,
      open: detail.hiddenPosition !== true && detail.positionStatus !== 'CLOSED',
      description,
      deadline: resolvedDeadline,
    };
  });

  return {
    ...harvested,
    failed: harvested.failed + queryErrors,
  };
}
