import { detailText } from '../../workflows/application/jobkorea-detail.js';
import {
  offersImmediateApply,
  parseJobKoreaSearchPage,
  toJobKoreaJob,
} from '../../workflows/application/jobkorea-postings.js';
import { interleaveJobsByKeyword } from '../../workflows/application/keyword-merge.js';
import { fetchText } from '../public-jobs/text.js';
import { harvest } from './common.js';

const SEARCH_URL = 'https://www.jobkorea.co.kr/Search/';
const DETAIL_URL = 'https://www.jobkorea.co.kr/Recruit/GI_Read_Comt_Ifrm';
const DISCOVERY_KEYWORDS = Object.freeze([
  '정보보안',
  '보안 엔지니어',
  '보안 인프라',
  '방화벽',
  'SIEM',
  '침해대응',
  '보안관제',
  '네트워크 보안',
]);
const MAX_PAGES_PER_KEYWORD = 2;

/**
 * @param {string} keyword
 * @param {number} page
 * @returns {string}
 */
function discoverySearchUrl(keyword, page) {
  const params = new URLSearchParams({
    stext: keyword,
    tabType: 'recruit',
    Page_No: String(page),
  });
  return `${SEARCH_URL}?${params}`;
}

/**
 * @param {import('../public-jobs/text.js').Fetcher} fetcher
 * @param {import('./common.js').Options} options
 * @returns {Promise<import('./common.js').Harvest>}
 */
export async function collectJobKoreaDiscovery(fetcher, options) {
  /** @type {import('./common.js').Candidate[][]} */
  const perKeyword = [];
  let listFailed = 0;
  /** @type {unknown} */
  let firstError;

  for (const keyword of DISCOVERY_KEYWORDS) {
    /** @type {import('./common.js').Candidate[]} */
    const list = [];
    /** @type {Set<string>} */
    const seen = new Set();
    try {
      for (let page = 1; page <= MAX_PAGES_PER_KEYWORD; page += 1) {
        const html = await fetchText(fetcher, discoverySearchUrl(keyword, page));
        const postings = parseJobKoreaSearchPage(html);
        const before = list.length;
        for (const posting of postings) {
          if (seen.has(posting.id)) continue;
          seen.add(posting.id);
          const mapped = toJobKoreaJob(posting);
          const applyMode = offersImmediateApply(posting) ? '즉시지원' : '홈페이지지원';
          const mappedDescription = mapped.description ?? '';
          const educationLine = mappedDescription
            .split('\n')
            .find((line) => line.startsWith('학력:'));
          const exp = String(mapped.experience || '').trim();
          const career = !exp
            ? null
            : exp === '0'
              ? '신입'
              : /경력|신입|무관/.test(exp)
                ? exp
                : `경력 ${exp}`;
          list.push({
            id: posting.id,
            url: mapped.url ?? '',
            title: mapped.position ?? '',
            company: mapped.company ?? undefined,
            location: mapped.location || '대한민국',
            career,
            education: educationLine || null,
            description: `[${applyMode}]\n${mappedDescription}`,
            deadline: null,
          });
        }
        if (list.length === before) break;
      }
    } catch (error) {
      listFailed += 1;
      if (firstError === undefined) firstError = error;
    }
    if (list.length > 0) perKeyword.push(list);
  }

  if (listFailed === DISCOVERY_KEYWORDS.length && firstError !== undefined) {
    throw firstError;
  }

  const merged = interleaveJobsByKeyword(perKeyword);
  const harvested = await harvest('jobkorea', merged, options, async (row) => {
    try {
      const html = await fetchText(fetcher, `${DETAIL_URL}?Gno=${encodeURIComponent(row.id)}`);
      const body = detailText(html);
      return body ? { ...row, description: `${row.description ?? ''}\n${body}` } : row;
    } catch {
      return row;
    }
  });

  return {
    ...harvested,
    failed: harvested.failed + listFailed,
  };
}
