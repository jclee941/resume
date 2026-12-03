import { fetchText, mapSettled } from '../public-jobs/text.js';
import { harvest, tryDeadline } from './common.js';
import { optionalText } from './payload.js';

export const GREETING_WORKSPACES = Object.freeze([
  { slug: 'musinsa', company: '무신사', homePath: '/ko/home' },
  { slug: 'kurly', company: '컬리', homePath: '/ko/home' },
  { slug: 'oliveyoung', company: 'CJ올리브영', homePath: '/ko/home' },
  { slug: 'kakaomobility', company: '카카오모빌리티', homePath: '/ko/home' },
  { slug: 'kakaopay', company: '카카오페이', homePath: '/' },
]);

const GENERIC_DIVISION =
  /^(?:수시채용|상시채용|정기채용|공채|수시|상시|일반|경력|신입|인턴|계약직|정규직|채용|전체)$/;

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
 * @param {string} html
 * @returns {Record<string, unknown>}
 */
function parseNextData(html) {
  const match = /<script\b[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!match) throw new Error('greeting: missing __NEXT_DATA__');
  return record(JSON.parse(match[1]));
}

/**
 * @param {Record<string, unknown>} nextData
 * @returns {unknown[]}
 */
function dehydratedQueries(nextData) {
  const props = record(nextData.props);
  const pageProps = record(props.pageProps);
  const dehydrated = record(pageProps.dehydratedState);
  return Array.isArray(dehydrated.queries) ? dehydrated.queries : [];
}

/**
 * @param {unknown} opening
 * @param {{ slug: string; company: string }} workspace
 * @returns {import('./common.js').Candidate | null}
 */
function toCandidate(opening, workspace) {
  const item = record(opening);
  if (item.deploy === false || item.openingId == null) return null;
  const openingId =
    typeof item.openingId === 'number' && Number.isFinite(item.openingId)
      ? String(item.openingId)
      : optionalText(item.openingId) || '';
  if (!openingId) return null;
  const title = optionalText(item.title);
  if (!title) return null;
  const division = optionalText(record(item.workspaceDivision).division);
  const company = division && !GENERIC_DIVISION.test(division) ? division : workspace.company;
  const positionBlock = record(item.openingJobPosition);
  const firstPos = Array.isArray(positionBlock.openingJobPositions)
    ? record(positionBlock.openingJobPositions[0])
    : {};
  const place = record(firstPos.workspacePlace);
  const location = optionalText(place.place) || optionalText(place.location) || '대한민국';
  const careerObj = record(firstPos.jobPositionCareer);
  const careerFrom = Number(careerObj.careerFrom);
  const careerTo = Number(careerObj.careerTo);
  const career =
    Number.isFinite(careerFrom) && careerFrom > 0
      ? Number.isFinite(careerTo) && careerTo > careerFrom
        ? `경력 ${careerFrom}-${careerTo}년`
        : `경력 ${careerFrom}년 이상`
      : null;
  const rawDue = optionalText(item.dueDate);
  return {
    id: `${workspace.slug}-${openingId}`,
    url: `https://${workspace.slug}.career.greetinghr.com/ko/o/${openingId}`,
    title,
    company,
    location,
    career,
    open: true,
    deadline: tryDeadline(rawDue),
  };
}

/**
 * @param {import('../public-jobs/text.js').Fetcher} fetcher
 * @param {import('./common.js').Options} options
 * @returns {Promise<import('./common.js').Harvest>}
 */
export async function collectGreeting(fetcher, options) {
  const settled = await mapSettled([...GREETING_WORKSPACES], 3, async (workspace) => {
    const html = await fetchText(
      fetcher,
      `https://${workspace.slug}.career.greetinghr.com${workspace.homePath}`
    );
    const queries = dehydratedQueries(parseNextData(html));
    const openingsQuery = queries.find((entry) => {
      const q = record(entry);
      return Array.isArray(q.queryKey) && q.queryKey[0] === 'openings';
    });
    if (!openingsQuery) throw new Error(`greeting(${workspace.slug}): missing openings query`);
    const list = record(record(openingsQuery).state).data;
    if (!Array.isArray(list)) throw new Error(`greeting(${workspace.slug}): invalid openings list`);
    return list
      .map((item) => toCandidate(item, workspace))
      .filter(/** @returns {item is import('./common.js').Candidate} */ (item) => item !== null);
  });

  /** @type {import('./common.js').Candidate[]} */
  const all = [];
  let listFailed = 0;
  /** @type {unknown} */
  let firstError;
  for (const result of settled) {
    if (result.status === 'fulfilled') {
      all.push(...result.value);
    } else {
      listFailed += 1;
      if (firstError === undefined) firstError = result.reason;
    }
  }
  if (listFailed === GREETING_WORKSPACES.length && firstError !== undefined) {
    throw firstError;
  }

  const harvested = await harvest('greeting', all, options, async (row) => {
    const html = await fetchText(fetcher, row.url);
    const queries = dehydratedQueries(parseNextData(html));
    const detailQuery = queries.find((entry) => {
      const q = record(entry);
      return Array.isArray(q.queryKey) && q.queryKey[1] === 'getOpeningById';
    });
    const payload = detailQuery ? record(record(record(detailQuery).state).data).data : null;
    const data = record(payload);
    const info = record(data.openingsInfo);
    const status = optionalText(info.status);
    const positionSetting = record(data.jobPositionSetting);
    const firstPos = Array.isArray(positionSetting.jobPositions)
      ? record(positionSetting.jobPositions[0])
      : {};
    const place = record(firstPos.workspacePlace);
    const detailLocation = optionalText(place.place) || optionalText(place.location);
    const rawDue = optionalText(info.dueDate);
    const hasDueField = 'dueDate' in info;
    return {
      ...row,
      open: info.deploy !== false && (!status || status === 'OPEN'),
      location: detailLocation || row.location,
      description: optionalText(info.detail) || '',
      deadline: hasDueField ? tryDeadline(rawDue) : row.deadline,
    };
  });

  return {
    ...harvested,
    failed: harvested.failed + listFailed,
  };
}
