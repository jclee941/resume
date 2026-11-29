/**
 * @fileoverview 클린아이 잡플러스 (job.cleaneye.go.kr), the recruitment board of local public
 * enterprises and foundations. The list endpoint answers JSON, 10 rows a page with no page-size
 * option; `status` 709001 is 진행중 and 709002 is 접수예정. Only 서울·인천·경기 rows are read, and a
 * detail page is fetched only for an IT or generic "직원 채용" title.
 * @module services/public-jobs/cleaneye
 */
import { isNonItTitle, itTerms, needsDetail, relevanceScore } from './filter.js';
import { extractSalary } from './salary.js';
import {
  deadlineIso,
  fetchText,
  htmlToText,
  mapSettled,
  partitionSettled,
  summarize,
  toIsoDate,
} from './text.js';

const LIST_URL = 'https://job.cleaneye.go.kr/user/selectYpRecruitment.do';
const DETAIL_URL = 'https://job.cleaneye.go.kr/user/ypCareersData.do';
export const CLEANEYE_STATUSES = Object.freeze(['709001', '709002']);
/** @type {Readonly<Record<string, string>>} */
export const CAPITAL_AREA_SIDO = Object.freeze({
  '007001': '서울',
  '007004': '인천',
  '007008': '경기',
});
const PAGE_SIZE = 10;
const MAX_PAGES = 40;

/**
 * @typedef {import('./text.js').Fetcher} Fetcher
 * @typedef {import('./repository.js').PublicPosting} PublicPosting
 * @typedef {import('./alio.js').Harvest} Harvest
 * @typedef {{ empyear: string; ypEntId: string; entSeq: string; sidoCd?: string; entName?: string; entTitle?: string; pubDate?: string; pubEndDate?: string }} CleaneyeItem
 */

/**
 * @param {string} text
 * @returns {{ list: CleaneyeItem[]; cnt: number }}
 */
function parseListPayload(text) {
  /** @type {{ list?: unknown; cnt?: unknown }} */
  const payload = JSON.parse(text);
  const list = Array.isArray(payload?.list) ? /** @type {CleaneyeItem[]} */ (payload.list) : [];
  return { list, cnt: Number(payload?.cnt) || list.length };
}

/**
 * @param {Fetcher} fetcher
 * @param {string} status
 * @returns {Promise<{ items: CleaneyeItem[]; failed: number }>}
 */
async function listCleaneyePages(fetcher, status) {
  const readPage = async (/** @type {number} */ page) =>
    parseListPayload(await fetchText(fetcher, LIST_URL, { pageIndex: String(page), status }));
  const first = await readPage(1);
  const pages = Math.min(MAX_PAGES, Math.ceil(first.cnt / PAGE_SIZE));
  const rest = Array.from({ length: Math.max(0, pages - 1) }, (_, index) => index + 2);
  const settled = await mapSettled(rest, 3, readPage);
  let failed = 0;
  /** @type {CleaneyeItem[]} */
  const items = [...first.list];
  for (const result of settled) {
    if (result.status === 'fulfilled') items.push(...result.value.list);
    else failed += 1;
  }
  return { items, failed };
}

/**
 * @param {Fetcher} fetcher
 * @param {string} status
 * @returns {Promise<CleaneyeItem[]>}
 */
export async function listCleaneye(fetcher, status) {
  return (await listCleaneyePages(fetcher, status)).items;
}

/**
 * @param {CleaneyeItem} item
 * @returns {string} the public GET address of the posting
 */
export function cleaneyeDetailUrl(item) {
  const query = new URLSearchParams({
    empyear: item.empyear,
    ypEntId: item.ypEntId,
    entSeq: item.entSeq,
  });
  return `${DETAIL_URL}?${query}`;
}

/**
 * @param {string} html
 * @returns {string} the "모집분야 및 인원" section text; the nav header also says 기관정보, so the
 *   section ends at "기관정보 기관명"
 */
export function parseCleaneyeBody(html) {
  const text = htmlToText(html);
  const start = text.indexOf('모집분야 및 인원');
  if (start < 0) return '';
  const end = text.indexOf('기관정보 기관명', start);
  return text.slice(start, end > start ? end : start + 4000).trim();
}

/**
 * @param {CleaneyeItem} item
 * @param {string} body
 * @returns {PublicPosting | null}
 */
export function toCleaneyePosting(item, body) {
  if (isNonItTitle(item.entTitle ?? '')) return null;
  const terms = itTerms(`${item.entTitle ?? ''} ${body}`);
  if (terms.length === 0) return null;
  const location = CAPITAL_AREA_SIDO[item.sidoCd ?? ''] ?? null;
  const salary = extractSalary(body);
  return {
    id: `cleaneye-${item.empyear}-${item.ypEntId}-${item.entSeq}`,
    source: 'cleaneye',
    url: cleaneyeDetailUrl(item),
    title: item.entTitle ?? '',
    company: item.entName ?? '',
    location,
    salary,
    description: [
      salary,
      summarize(
        {
          접수기간: `${item.pubDate ?? ''} ~ ${item.pubEndDate ?? ''}`,
          모집: body.replace('모집분야 및 인원', '').trim(),
        },
        600
      ),
    ]
      .filter(Boolean)
      .join(' | '),
    terms,
    career: null,
    score: relevanceScore({ terms, location, education: body }),
    deadline: deadlineIso(toIsoDate(item.pubEndDate)),
  };
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
function isTimeoutOrAbort(error) {
  if (!(error instanceof Error)) return false;
  const cause = error.cause;
  const causeName = cause && typeof cause === 'object' && 'name' in cause ? String(cause.name) : '';
  return (
    error.name === 'TimeoutError' ||
    error.name === 'AbortError' ||
    causeName === 'TimeoutError' ||
    causeName === 'AbortError' ||
    /timeout|aborted/i.test(error.message)
  );
}

/**
 * @param {Fetcher} fetcher
 * @param {{ budget: number }} options
 * @returns {Promise<Harvest>}
 */
export async function collectCleaneye(fetcher, { budget }) {
  /** @type {CleaneyeItem[]} */
  const items = [];
  let listFailed = 0;
  /** @type {unknown[]} */
  const statusErrors = [];
  for (const status of CLEANEYE_STATUSES) {
    try {
      const pageResult = await listCleaneyePages(fetcher, status);
      items.push(...pageResult.items);
      listFailed += pageResult.failed;
    } catch (error) {
      if (status === CLEANEYE_STATUSES[0] && items.length === 0 && isTimeoutOrAbort(error)) {
        throw error;
      }
      statusErrors.push(error);
      listFailed += 1;
    }
  }
  if (statusErrors.length === CLEANEYE_STATUSES.length) throw statusErrors[0];
  const candidates = items
    .filter(
      (item) =>
        Object.hasOwn(CAPITAL_AREA_SIDO, item.sidoCd ?? '') && needsDetail(item.entTitle ?? '')
    )
    .slice(0, budget);
  const settled = await mapSettled(candidates, 4, async (item) =>
    toCleaneyePosting(item, parseCleaneyeBody(await fetchText(fetcher, cleaneyeDetailUrl(item))))
  );
  const { values, failed: detailFailed } = partitionSettled(settled);
  return {
    listed: items.length,
    candidates: candidates.length,
    failed: listFailed + detailFailed,
    postings: values,
  };
}
