/**
 * @fileoverview 클린아이 잡플러스 (job.cleaneye.go.kr), the recruitment board of local public
 * enterprises and foundations. Prefers the official data.go.kr Open API (`openApiEmployInfo`)
 * when `DATA_GO_KR_API_KEY` is configured (since `job.cleaneye.go.kr` intermittently times out
 * from Cloudflare egress), falling back to the legacy portal JSON/HTML scraper when no API key is
 * supplied. Only 서울·인천·경기 rows are read.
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

export const CLEANEYE_OPEN_API_URL =
  'https://apis.data.go.kr/B551982/openApiEmployInfo/openXmlEmployInfo';
const LIST_URL = 'https://job.cleaneye.go.kr/user/selectYpRecruitment.do';
const DETAIL_URL = 'https://job.cleaneye.go.kr/user/ypCareersData.do';
export const CLEANEYE_STATUSES = Object.freeze(['709001', '709002']);
/** @type {Readonly<Record<string, string>>} */
export const CAPITAL_AREA_SIDO = Object.freeze({
  '007001': '서울',
  '007004': '인천',
  '007008': '경기',
});
const OPEN_API_OPEN_STATUS = /모집중|모집예정|진행중|접수예정/;
const OPEN_API_NO_DATA_CODE = '3';
const PAGE_SIZE = 10;
const MAX_PAGES = 40;

/**
 * @typedef {import('./text.js').Fetcher} Fetcher
 * @typedef {import('./repository.js').PublicPosting} PublicPosting
 * @typedef {import('./alio.js').Harvest} Harvest
 * @typedef {{ empyear: string; ypEntId: string; entSeq: string; sidoCd?: string; entName?: string; entTitle?: string; pubDate?: string; pubEndDate?: string }} CleaneyeItem
 * @typedef {Record<string, string>} CleaneyeOpenApiItem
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
 * Builds the Cleaneye Open API request URL without double-encoding an already encoded key.
 * @param {string} apiKey
 * @param {string} sidoCd
 * @returns {string}
 */
export function buildCleaneyeOpenApiUrl(apiKey, sidoCd) {
  const trimmed = apiKey.trim();
  const serviceKey = trimmed.includes('%') ? trimmed : encodeURIComponent(trimmed);
  return `${CLEANEYE_OPEN_API_URL}?serviceKey=${serviceKey}&sidoCd=${encodeURIComponent(sidoCd)}&type=xml`;
}

/**
 * @param {string} raw
 * @returns {string}
 */
function decodeXmlEntities(raw) {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#0?39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, code) => {
      const point = Number(code);
      return point >= 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const point = Number.parseInt(hex, 16);
      return point >= 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '';
    })
    .replace(/&amp;/g, '&');
}

/**
 * @param {string | undefined} raw
 * @returns {string}
 */
function cleanApiField(raw) {
  if (!raw) return '';
  const cleaned = decodeXmlEntities(raw).replace(/\s+/g, ' ').trim();
  return cleaned === '' || cleaned === 'null' || cleaned === '-' || cleaned === '없음'
    ? ''
    : cleaned;
}

/**
 * @param {string} xml
 * @param {string} tag
 * @returns {string}
 */
function extractXmlTag(xml, tag) {
  const match = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i').exec(xml);
  return match ? cleanApiField(match[1]) : '';
}

/**
 * Parses `openXmlEmployInfo` XML responses from `apis.data.go.kr`.
 * @param {string} xml
 * @returns {CleaneyeOpenApiItem[]}
 */
export function parseCleaneyeOpenApiXml(xml) {
  if (/<OpenAPI_ServiceResponse\b/i.test(xml)) {
    const code = extractXmlTag(xml, 'returnReasonCode');
    const errMsg = extractXmlTag(xml, 'errMsg');
    const authMsg = extractXmlTag(xml, 'returnAuthMsg');
    throw new Error(
      `apis.data.go.kr openApiEmployInfo error (${code || 'unknown'}): ${errMsg || authMsg || 'request failed'}`
    );
  }
  const resultCode = extractXmlTag(xml, 'resultCode');
  const resultMsg = extractXmlTag(xml, 'resultMsg');
  if (resultCode === OPEN_API_NO_DATA_CODE) return [];
  if (resultCode && resultCode !== '0' && resultCode !== '00') {
    throw new Error(
      `apis.data.go.kr openApiEmployInfo error (${resultCode}): ${resultMsg || 'unknown error'}`
    );
  }
  if (!/<openXmlEmployInfo-header\b/i.test(xml) && !/<item\b/i.test(xml)) {
    throw new Error('apis.data.go.kr openApiEmployInfo error: unexpected response format');
  }
  /** @type {CleaneyeOpenApiItem[]} */
  const items = [];
  for (const match of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    /** @type {CleaneyeOpenApiItem} */
    const item = {};
    for (const field of match[1].matchAll(/<([A-Za-z0-9_]+)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/g)) {
      item[field[1]] = cleanApiField(field[2]);
    }
    items.push(item);
  }
  return items;
}

/**
 * Converts one Cleaneye Open API `<item>` into a `PublicPosting` if it is IT/security-relevant.
 * @param {CleaneyeOpenApiItem} item
 * @param {string} [sidoCd]
 * @returns {PublicPosting | null}
 */
export function toCleaneyeOpenApiPosting(item, sidoCd) {
  const title = item.ENT_TITLE || '';
  if (!item.NO || !title || isNonItTitle(title)) return null;
  const searchable = [
    title,
    item.ENT_RECRUIT,
    item.POSITION,
    item.DUTY_DETAIL,
    item.ENT_LICENSE1,
    item.ENT_LICENSE2,
    item.ENT_LICENSE3,
    item.ENT_LICENSE4,
    item.SPECIAL_ITEM,
  ]
    .filter(Boolean)
    .join(' ');
  const terms = itTerms(searchable);
  if (terms.length === 0) return null;
  const location =
    (sidoCd ? CAPITAL_AREA_SIDO[sidoCd] : undefined) ?? (item.WORK_PLACE || item.SIDO_CD || null);
  const career = item.EMPLOY_GB || null;
  const salarySource = item.YEARINCOME
    ? /^(?:연봉|급여|보수|월급)/.test(item.YEARINCOME)
      ? item.YEARINCOME
      : `연봉: ${item.YEARINCOME}`
    : '';
  const salary = extractSalary(salarySource) ?? extractSalary(item.DUTY_DETAIL || '');
  const licenses = [item.ENT_LICENSE1, item.ENT_LICENSE2, item.ENT_LICENSE3, item.ENT_LICENSE4]
    .filter(Boolean)
    .join(', ');
  const url = item.URL || `${DETAIL_URL}?idx=${encodeURIComponent(item.NO)}`;
  const education = [item.DUTY_DETAIL, item.SPECIAL_ITEM, item.JOB_SEEK_ETC]
    .filter(Boolean)
    .join(' ');
  const deadline = deadlineIso(toIsoDate(item.PUB_END_DATE));
  const description = [
    salary,
    summarize(
      {
        모집분야: item.ENT_RECRUIT,
        채용구분: career,
        고용형태: item.JOB_TYPE,
        직위: item.POSITION,
        근무지: item.WORK_PLACE || item.SIDO_CD,
        접수기간: [item.PUB_DATE, item.PUB_END_DATE].filter(Boolean).join(' ~ '),
        직무: item.DUTY_DETAIL,
        자격증: licenses,
        우대사항: item.SPECIAL_ITEM,
      },
      600
    ),
  ]
    .filter(Boolean)
    .join(' | ');
  return {
    id: `cleaneye-${item.NO}`,
    source: 'cleaneye',
    url,
    title,
    company: item.ENT_NAME || '',
    location,
    salary,
    description,
    terms,
    career,
    score: relevanceScore({ terms, location, education, career }),
    deadline,
  };
}

/**
 * Strips raw or URL-encoded `apiKey` tokens from propagated error messages.
 * @param {unknown} error
 * @param {string} apiKey
 * @returns {Error}
 */
function redactApiKeyError(error, apiKey) {
  const message = error instanceof Error ? error.message : String(error);
  const trimmed = apiKey.trim();
  const candidates = [...new Set([apiKey, trimmed, encodeURIComponent(trimmed)].filter(Boolean))];
  let sanitized = message;
  for (const token of candidates) {
    sanitized = sanitized.replaceAll(token, '[REDACTED]');
  }
  return error instanceof Error && sanitized === error.message ? error : new Error(sanitized);
}

/**
 * @param {Fetcher} fetcher
 * @param {{ apiKey: string; budget: number; today?: string }} options
 * @returns {Promise<Harvest>}
 */
async function collectCleaneyeOpenApi(fetcher, { apiKey, budget, today }) {
  const sidoCodes = Object.keys(CAPITAL_AREA_SIDO);
  const settled = await mapSettled(sidoCodes, 3, async (sidoCd) => {
    const xml = await fetchText(fetcher, buildCleaneyeOpenApiUrl(apiKey, sidoCd));
    return { sidoCd, items: parseCleaneyeOpenApiXml(xml) };
  });
  let failed = 0;
  let fulfilledCount = 0;
  /** @type {unknown} */
  let firstError;
  /** @type {Array<{ item: CleaneyeOpenApiItem; sidoCd: string }>} */
  const openRows = [];
  const seenNos = new Set();
  for (const result of settled) {
    if (result.status === 'rejected') {
      failed += 1;
      if (firstError === undefined) firstError = result.reason;
      continue;
    }
    fulfilledCount += 1;
    const { sidoCd, items } = result.value;
    for (const item of items) {
      if (!item.NO || seenNos.has(item.NO)) continue;
      seenNos.add(item.NO);
      if (item.STATUS && !OPEN_API_OPEN_STATUS.test(item.STATUS)) continue;
      const due = toIsoDate(item.PUB_END_DATE);
      if (today && due && due < today) continue;
      openRows.push({ item, sidoCd });
    }
  }
  if (fulfilledCount === 0 && firstError !== undefined) {
    throw redactApiKeyError(firstError, apiKey);
  }
  /** @type {PublicPosting[]} */
  const matched = [];
  for (const { item, sidoCd } of openRows) {
    const posting = toCleaneyeOpenApiPosting(item, sidoCd);
    if (posting) matched.push(posting);
  }
  return {
    listed: openRows.length,
    candidates: matched.length,
    failed,
    postings: matched.slice(0, budget),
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
 * @param {{ budget: number; today?: string; apiKey?: string }} options
 * @returns {Promise<Harvest>}
 */
export async function collectCleaneye(fetcher, { budget, today, apiKey }) {
  const normalizedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (normalizedKey) {
    return collectCleaneyeOpenApi(fetcher, { apiKey: normalizedKey, budget, today });
  }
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
