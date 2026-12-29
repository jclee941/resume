/**
 * @fileoverview Page steps of a JobKorea 즉시지원 application, observed with a real browser
 * (2026-10-03/08, updated 2026-12-29 for the Next.js GI_Read layout): the logged-in posting page
 * (/Recruit/GI_Read/<gNo>) places `#recommended-section` (`AIRecommendList`) ahead of the primary
 * sidebar `ApplyButton` in DOM order, so posting-page control lookup MUST exclude recommendation
 * sections and prefer `[data-sentry-component="ApplyButton"]` inside `JobInfo`/`BaseSidebar`.
 * Clicking 즉시지원 opens the `/Recruit/OnPass` popup whose host, pathname, and query parameters
 * (`gNo` or `giNo`/`GI_No` matching the posting's `gNo` or `jobSubId`) are verified fail-closed
 * before clicking 지원하기; JobKorea then answers 지원완료 되었습니다. Every wait is bounded so a
 * stalled page fails fast.
 * @module workflows/application/jobkorea-apply-page
 */
import { isJobKoreaHost } from '../../services/jobkorea-request-filter.js';

export const ONPASS_PATH = '/Recruit/OnPass';
export const STEP_TIMEOUT_MS = 20_000;
const POLL_INTERVAL_MS = 500;
const CONTROL_SELECTOR = 'a,button,input[type="button"],input[type="submit"]';
const FLIGHT_CHUNK = /self\.__next_f\.push\(\[1,\s*("(?:[^"\\]|\\.)*")\]\)/g;
const ONPASS_ID_PARAMS = new Set(['gno', 'gi_no', 'gino', 'jobid']);

export const EXCLUDED_POSTING_CONTAINERS = [
  '#recommended-section',
  '[data-sentry-component="AIRecommendList"]',
  '[data-sentry-component="AIRecommendCard"]',
  '[data-jobview-section*="recommend" i]',
].join(',');

export const NEXT_POSTING_LAYOUT_MARKERS = [
  '[data-sentry-component="ApplyButton"]',
  '[data-sentry-component="JobInfo"]',
  '[data-sentry-component="BaseSidebar"]',
  '#recommended-section',
  '[data-sentry-component="AIRecommendList"]',
].join(',');

export const PRIMARY_POSTING_CONTAINERS = [
  '[data-sentry-component="JobInfo"]',
  '[data-sentry-component="BaseSidebar"]',
].join(',');

export const IMMEDIATE_APPLY_TEXT = /즉시\s*지원/;
export const ALREADY_APPLIED_TEXT = /지원\s*완료|이미\s*지원/;
export const HOMEPAGE_APPLY_TEXT = /홈페이지\s*지원/;
export const WAITING_APPLY_TEXT = /대기중/;
export const SUBMIT_TEXT = /^지원\s*하기$/;
export const SUBMITTED_TEXT = /지원\s*완료\s*되었습니다|지원이\s*완료/;
/** Postings that need more than the stored resume (company form, screening questions). */
export const CUSTOM_FORM_TEXT = /자사\s*양식|사전\s*질문|질문에\s*답변|지원서\s*양식\s*다운로드/;

/**
 * @typedef {import('@cloudflare/puppeteer').Page} ApplyPage
 * @typedef {ApplyPage | import('@cloudflare/puppeteer').Frame} ApplyFrame
 * @typedef {{
 *   kind: 'applied' | 'immediate' | 'homepage' | 'non_immediate';
 *   text: string;
 *   selector?: string;
 * }} PostingApplyControl
 * @typedef {{
 *   jobSubId: string | null;
 *   receptionTypes: string[];
 *   homepageUrl: string | null;
 * }} JobKoreaPostingMeta
 */

/**
 * Extracts the numeric posting id (`gNo`) from a `/Recruit/GI_Read/<gNo>` URL.
 * @param {string | null | undefined} rawUrl
 * @returns {string | null}
 */
export function parsePostingGnoFromUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  return rawUrl.match(/\/Recruit\/GI_Read\/(\d+)/i)?.[1] ?? null;
}

/**
 * Decodes Next.js flight chunks when present, returning combined text to parse posting metadata.
 * @param {string} html
 * @returns {string}
 */
function extractFlightPayload(html) {
  if (typeof html !== 'string' || !html) return '';
  /** @type {string[]} */
  const chunks = [];
  for (const match of html.matchAll(FLIGHT_CHUNK)) {
    try {
      const decoded = JSON.parse(match[1]);
      if (typeof decoded === 'string') chunks.push(decoded);
    } catch {
      // Ignore malformed flight chunk and fall back to raw HTML below.
    }
  }
  return chunks.length > 0 ? chunks.join('') : html;
}

/**
 * Extracts the balanced JSON delimited by `openChar` / `closeChar` starting at `start`.
 * @param {string} text
 * @param {number} start
 * @param {'[' | '{'} openChar
 * @param {']' | '}'} closeChar
 * @returns {string | null}
 */
function balancedJsonAt(text, start, openChar, closeChar) {
  if (text[start] !== openChar) return null;
  let depth = 0;
  let inString = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (char === '\\') index += 1;
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
    } else if (char === openChar) {
      depth += 1;
    } else if (char === closeChar) {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return null;
}

/**
 * @param {unknown} raw
 * @returns {string | null}
 */
function safeHttpUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Finds the innermost balanced `{...}` object in `payload` that strictly encloses `idx`.
 * @param {string} payload
 * @param {number} idx
 * @param {number} [maxLookback]
 * @returns {string | null}
 */
function enclosingJsonObjectAt(payload, idx, maxLookback = 4_000) {
  const minPos = Math.max(0, idx - maxLookback);
  for (
    let pos = payload.lastIndexOf('{', idx);
    pos >= minPos;
    pos = payload.lastIndexOf('{', pos - 1)
  ) {
    const rawObj = balancedJsonAt(payload, pos, '{', '}');
    if (rawObj && pos + rawObj.length > idx) return rawObj;
    if (pos === 0) break;
  }
  return null;
}

/**
 * Whether `segment` mentions a `"jobId"` belonging to a different posting than `gnoDigits`.
 * @param {string} segment
 * @param {string} gnoDigits
 * @returns {boolean}
 */
function hasForeignJobId(segment, gnoDigits) {
  for (const match of segment.matchAll(/"jobId"\s*:\s*"?(\d+)"?(?=\s*[,}])/g)) {
    if (match[1] !== gnoDigits) return true;
  }
  return false;
}

/**
 * Locates the JSON segment belonging to `gnoDigits` inside the Next.js flight payload so
 * unrelated postings or recommendation lists on the page cannot pollute metadata parsing.
 * Extracts `jobSubId` strictly from the parsed JSON object enclosing `"jobId":<gnoDigits>`.
 * @param {string} payload
 * @param {string} gnoDigits
 * @returns {{ jobSubId: string | null; scope: string | null; anchorOffset: number }}
 */
function extractTargetJobScope(payload, gnoDigits) {
  const jobIdPattern = new RegExp(`"jobId"\\s*:\\s*"?${gnoDigits}"?(?=\\s*[,}])`, 'g');
  let jobSubId = null;
  let anchorIndex = -1;

  for (const match of payload.matchAll(jobIdPattern)) {
    const idx = match.index ?? -1;
    if (idx < 0) continue;
    const rawObj = enclosingJsonObjectAt(payload, idx);
    if (!rawObj) continue;
    try {
      const parsed = JSON.parse(rawObj);
      if (String(parsed?.jobId ?? '') !== gnoDigits) continue;
      if (anchorIndex < 0) anchorIndex = idx;
      const sub = parsed?.jobSubId;
      if (sub !== undefined && sub !== null && /^\d+$/.test(String(sub))) {
        jobSubId = String(sub);
        anchorIndex = idx;
        break;
      }
    } catch {
      // Skip malformed enclosing object instead of scanning across object boundaries.
    }
  }

  if (anchorIndex < 0) {
    const queryKeyMatch = payload.match(
      new RegExp(`"queryKey"\\s*:\\s*\\[\\s*"JOBS"\\s*,\\s*"${gnoDigits}"\\s*\\]`)
    );
    if (queryKeyMatch && typeof queryKeyMatch.index === 'number') {
      anchorIndex = queryKeyMatch.index;
    }
  }

  if (anchorIndex < 0) return { jobSubId: null, scope: null, anchorOffset: -1 };

  // In Next.js React Query hydration for GI_Read/<gNo>, `reception` precedes `extension.common`
  // inside the same `["JOBS", "<gNo>"]` dehydrated query object.
  const windowStart = Math.max(0, anchorIndex - 12_000);
  const windowEnd = Math.min(payload.length, anchorIndex + 2_000);
  return {
    jobSubId,
    scope: payload.slice(windowStart, windowEnd),
    anchorOffset: anchorIndex - windowStart,
  };
}

/**
 * Extracts the target posting's `jobSubId`, `receptionTypes`, and external `homepageUrl` from
 * the `GI_Read/<gNo>` HTML / Next.js flight payload. Strictly scopes extraction to the matching
 * `targetGno` block so AI-recommended cards or redirected postings can never pollute metadata.
 * @param {string} html
 * @param {string | null | undefined} targetGno
 * @returns {JobKoreaPostingMeta}
 */
export function parseJobKoreaPostingMeta(html, targetGno) {
  const payload = extractFlightPayload(html);
  const gnoDigits = typeof targetGno === 'string' ? targetGno.match(/^\d+$/)?.[0] : null;
  if (!payload || !gnoDigits) {
    return { jobSubId: null, receptionTypes: [], homepageUrl: null };
  }

  const { jobSubId, scope, anchorOffset } = extractTargetJobScope(payload, gnoDigits);
  if (!scope || anchorOffset < 0) {
    return { jobSubId: null, receptionTypes: [], homepageUrl: null };
  }

  /** @type {string[]} */
  const receptionTypes = [];
  /** @type {string | null} */
  let homepageUrl = null;
  const matches = [...scope.matchAll(/"receptionOptions"\s*:\s*\[/g)].filter(
    (match) => typeof match.index === 'number'
  );
  // Prefer the nearest `receptionOptions` before `anchorOffset` with no foreign `jobId` in between;
  // only fall back to the first match after `anchorOffset` if none precedes it and no foreign
  // `jobId` intervenes.
  const beforeMatches = matches.filter(
    (match) =>
      /** @type {number} */ (match.index) < anchorOffset &&
      !hasForeignJobId(scope.slice(match.index, anchorOffset), gnoDigits)
  );
  const afterMatches = matches.filter(
    (match) =>
      /** @type {number} */ (match.index) > anchorOffset &&
      !hasForeignJobId(scope.slice(anchorOffset, match.index), gnoDigits)
  );
  const receptionMatch = beforeMatches.at(-1) ?? afterMatches[0];
  if (receptionMatch && typeof receptionMatch.index === 'number') {
    const arrayStart = scope.indexOf('[', receptionMatch.index);
    const rawArray = arrayStart >= 0 ? balancedJsonAt(scope, arrayStart, '[', ']') : null;
    if (rawArray) {
      try {
        const parsed = JSON.parse(rawArray);
        if (Array.isArray(parsed)) {
          for (const option of parsed) {
            const type = typeof option?.type === 'string' ? option.type.trim().toUpperCase() : '';
            if (type && !receptionTypes.includes(type)) receptionTypes.push(type);
            if (type === 'HOMEPAGE' && !homepageUrl) {
              const entries = Array.isArray(option?.contents)
                ? option.contents
                : typeof option?.contents === 'string'
                  ? [option.contents]
                  : [];
              for (const entry of entries) {
                const candidate = safeHttpUrl(entry);
                if (candidate) {
                  homepageUrl = candidate;
                  break;
                }
              }
            }
          }
        }
      } catch {
        // Ignore unparseable receptionOptions block and rely on DOM controls.
      }
    }
  }

  return { jobSubId, receptionTypes, homepageUrl };
}

/**
 * Builds the set of numeric posting ids accepted in `/Recruit/OnPass` URL parameters for a job.
 * @param {string | null | undefined} targetGno
 * @param {string | null | undefined} jobSubId
 * @returns {Set<string>}
 */
export function buildExpectedOnPassIds(targetGno, jobSubId) {
  /** @type {Set<string>} */
  const ids = new Set();
  for (const raw of [targetGno, jobSubId]) {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (/^\d+$/.test(trimmed)) ids.add(trimmed);
  }
  return ids;
}

/**
 * Whether `rawUrl` is an https JobKorea URL whose pathname is `/Recruit/OnPass` (case-insensitive).
 * Rejects login redirects like `/Login/Login_Tot.asp?re_url=/Recruit/OnPass` and off-host URLs.
 * @param {string | null | undefined} rawUrl
 * @returns {URL | null}
 */
export function parseJobKoreaOnPassUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return null;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || !isJobKoreaHost(parsed.hostname)) return null;
  const pathLower = parsed.pathname.toLowerCase();
  const expectedPrefix = ONPASS_PATH.toLowerCase();
  if (pathLower !== expectedPrefix && !pathLower.startsWith(`${expectedPrefix}/`)) return null;
  return parsed;
}

/**
 * Verifies fail-closed that an OnPass popup URL is on JobKorea's `/Recruit/OnPass` route and
 * strictly targets one of `expectedIds` (the requested `gNo` or its paired `jobSubId`).
 * Rejects empty `expectedIds`, missing ID params, non-numeric ID params, or mismatched IDs.
 * @param {string | null | undefined} rawUrl
 * @param {Set<string>} expectedIds
 * @returns {boolean}
 */
export function isExpectedOnPassUrl(rawUrl, expectedIds) {
  if (!expectedIds || expectedIds.size === 0) return false;
  const parsed = parseJobKoreaOnPassUrl(rawUrl);
  if (!parsed) return false;
  /** @type {string[]} */
  const observedIds = [];
  for (const [key, value] of parsed.searchParams.entries()) {
    if (!ONPASS_ID_PARAMS.has(key.toLowerCase())) continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    if (!/^\d+$/.test(trimmed)) return false;
    observedIds.push(trimmed);
  }
  if (observedIds.length === 0) return false;
  return observedIds.every((digits) => expectedIds.has(digits));
}

/**
 * Inspects the posting page's primary apply control while strictly excluding recommendation lists
 * (`#recommended-section`, `AIRecommendList`, `AIRecommendCard`). On JobKorea's Next.js layout,
 * prefers `[data-sentry-component="ApplyButton"]` inside `JobInfo`/`BaseSidebar` (falling back
 * only to sidebar controls, never scanning the rest of the document).
 * @param {ApplyFrame} page
 * @returns {Promise<PostingApplyControl | null>}
 */
export async function findPostingApplyControl(page) {
  return page.evaluate(
    ({
      selector,
      excludedContainers,
      nextLayoutMarkers,
      primaryContainers,
      alreadySource,
      immediateSource,
      homepageSource,
      waitingSource,
    }) => {
      const alreadyRe = new RegExp(alreadySource);
      const immediateRe = new RegExp(immediateSource);
      const homepageRe = new RegExp(homepageSource);
      const waitingRe = new RegExp(waitingSource);
      const nodes = /** @type {NodeListOf<HTMLElement & { value?: string }>} */ (
        document.querySelectorAll(selector)
      );
      const isNextLayout =
        typeof document.querySelector === 'function' &&
        Boolean(document.querySelector(nextLayoutMarkers));
      /** @type {Array<{ index: number; node: HTMLElement & { value?: string }; text: string; isPrimary: boolean; inPrimaryContainer: boolean }>} */
      const eligible = [];
      for (const [index, node] of nodes.entries()) {
        if (typeof node.closest === 'function' && node.closest(excludedContainers)) continue;
        const text = (node.innerText || node.value || node.textContent || '')
          .replace(/\s+/g, ' ')
          .trim();
        const rect = node.getBoundingClientRect();
        if (!text || rect.width === 0 || rect.height === 0) continue;
        const isPrimary =
          (typeof node.getAttribute === 'function' &&
            node.getAttribute('data-sentry-component') === 'ApplyButton') ||
          (typeof node.closest === 'function' &&
            Boolean(node.closest('[data-sentry-component="ApplyButton"]')));
        const inPrimaryContainer =
          typeof node.closest === 'function' && Boolean(node.closest(primaryContainers));
        eligible.push({ index, node, text, isPrimary, inPrimaryContainer });
      }

      const sidebarPrimaryButtons = eligible.filter(
        (entry) => entry.isPrimary && entry.inPrimaryContainer
      );
      const primaryButtons =
        sidebarPrimaryButtons.length > 0
          ? sidebarPrimaryButtons
          : eligible.filter((entry) => entry.isPrimary);
      const scoped =
        primaryButtons.length > 0
          ? primaryButtons
          : isNextLayout
            ? eligible.filter((entry) => entry.inPrimaryContainer)
            : eligible;

      if (scoped.length === 0) return null;

      const applied = scoped.find((entry) => alreadyRe.test(entry.text));
      if (applied) {
        return /** @type {PostingApplyControl} */ ({ kind: 'applied', text: applied.text });
      }

      const immediate = scoped.find((entry) => immediateRe.test(entry.text));
      if (immediate) {
        immediate.node.setAttribute('data-jk-apply', String(immediate.index));
        return /** @type {PostingApplyControl} */ ({
          kind: 'immediate',
          selector: `[data-jk-apply="${immediate.index}"]`,
          text: immediate.text,
        });
      }

      const homepage = scoped.find((entry) => homepageRe.test(entry.text));
      if (homepage) {
        return /** @type {PostingApplyControl} */ ({ kind: 'homepage', text: homepage.text });
      }

      if (primaryButtons.length > 0) {
        if (primaryButtons.every((entry) => waitingRe.test(entry.text))) return null;
        return /** @type {PostingApplyControl} */ ({
          kind: 'non_immediate',
          text: primaryButtons[0].text,
        });
      }

      return null;
    },
    {
      selector: CONTROL_SELECTOR,
      excludedContainers: EXCLUDED_POSTING_CONTAINERS,
      nextLayoutMarkers: NEXT_POSTING_LAYOUT_MARKERS,
      primaryContainers: PRIMARY_POSTING_CONTAINERS,
      alreadySource: ALREADY_APPLIED_TEXT.source,
      immediateSource: IMMEDIATE_APPLY_TEXT.source,
      homepageSource: HOMEPAGE_APPLY_TEXT.source,
      waitingSource: WAITING_APPLY_TEXT.source,
    }
  );
}

/**
 * Marks the first visible control whose text matches `source` and returns its selector.
 * @param {ApplyFrame} page
 * @param {RegExp} pattern
 * @returns {Promise<{ selector: string; text: string } | null>}
 */
export async function findControl(page, pattern) {
  return page.evaluate(
    ({ selector, source, flags }) => {
      const matcher = new RegExp(source, flags);
      const nodes = /** @type {NodeListOf<HTMLElement & { value?: string }>} */ (
        document.querySelectorAll(selector)
      );
      for (const [index, node] of nodes.entries()) {
        const text = (node.innerText || node.value || node.textContent || '')
          .replace(/\s+/g, ' ')
          .trim();
        const rect = node.getBoundingClientRect();
        if (!matcher.test(text) || rect.width === 0 || rect.height === 0) continue;
        node.setAttribute('data-jk-apply', String(index));
        return { selector: `[data-jk-apply="${index}"]`, text };
      }
      return null;
    },
    { selector: CONTROL_SELECTOR, source: pattern.source, flags: pattern.flags }
  );
}

/**
 * @param {ApplyFrame} page
 * @returns {Promise<string>} the visible text, whitespace collapsed
 */
export async function bodyText(page) {
  return page.evaluate(
    () => (document.body?.innerText || '').replace(/\s+/g, ' ').trim(),
    undefined
  );
}

/**
 * Polls `probe` until it returns a value or `timeoutMs` passes.
 * @template T
 * @param {() => Promise<T | null>} probe
 * @param {number} [timeoutMs]
 * @returns {Promise<T | null>}
 */
export async function waitFor(probe, timeoutMs = STEP_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe().catch(() => null);
    if (value !== null) return value;
    if (Date.now() >= deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

/**
 * The OnPass form after 즉시지원 was clicked: a popup window inside the same browser context
 * (falling back to browser targets), an iframe layer, or the posting page itself when JobKorea
 * navigates in place. Only matches genuine https JobKorea `/Recruit/OnPass` routes.
 * @param {Pick<import('@cloudflare/puppeteer').Browser, 'targets'>} browser
 * @param {ApplyPage} page
 * @param {number} [timeoutMs]
 * @returns {Promise<ApplyFrame | null>}
 */
export async function openOnPass(browser, page, timeoutMs = STEP_TIMEOUT_MS) {
  const isOnPass = (/** @type {string} */ url) => parseJobKoreaOnPassUrl(url) !== null;
  return waitFor(async () => {
    const context = typeof page.browserContext === 'function' ? page.browserContext() : undefined;
    const targets =
      context && typeof context.targets === 'function' ? context.targets() : browser.targets();
    for (const target of targets) {
      if (!isOnPass(target.url())) continue;
      const popupPage = await target.page();
      if (popupPage) return popupPage;
    }
    if (isOnPass(page.url())) return page;
    return page.frames().find((frame) => isOnPass(frame.url())) ?? null;
  }, timeoutMs);
}
