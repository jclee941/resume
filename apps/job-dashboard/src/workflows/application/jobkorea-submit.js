/**
 * @fileoverview Applies to a JobKorea posting through 즉시지원. KV cookies do not carry into a new
 * Browser Rendering browser, so the account logs in inside the browser that applies (as the
 * history read does) and that login's cookies are replayed into a fresh context there. Postings
 * without 즉시지원 (홈페이지 or email application) or with a company form are skipped, never
 * counted as applied. In preview mode the flow stops at the OnPass popup without clicking 지원하기.
 * @module workflows/application/jobkorea-submit
 */
import {
  JOBKOREA_2FA_REQUIRED,
  mintJobKoreaSession as defaultMint,
} from '../../handlers/jobkorea/mint-session.js';
import { settleWithin } from '../../services/browser-session.js';
import { withJobKoreaBrowserSession as defaultWithBrowserSession } from '../../services/jobkorea-browser-session.js';
import { restrictToJobKorea } from '../../services/jobkorea-request-filter.js';
import { toJobKoreaBrowserCookies } from '../../services/resume-platform-sync/jobkorea-editor.js';
import {
  ALREADY_APPLIED_TEXT,
  CUSTOM_FORM_TEXT,
  STEP_TIMEOUT_MS,
  SUBMITTED_TEXT,
  SUBMIT_TEXT,
  bodyText,
  buildExpectedOnPassIds,
  findControl,
  findPostingApplyControl,
  isExpectedOnPassUrl,
  openOnPass,
  parseJobKoreaPostingMeta,
  parsePostingGnoFromUrl,
  waitFor,
} from './jobkorea-apply-page.js';
import { JOBKOREA_POSTING_URL } from './jobkorea-postings.js';

const BLOCKED_RESOURCE_TYPES = new Set(['image', 'media', 'font']);
/** The whole attempt, login included, inside the 5 minute apply step. */
const SUBMIT_BUDGET_MS = 150_000;
const CLEANUP_TIMEOUT_MS = 5_000;
const MAX_PRE_SUBMIT_DIALOGS = 5;
const DIALOG_SKIP_TEXT = /마감|삭제|종료/;

/**
 * @typedef {import('./application-submitters.js').SubmitResult} SubmitResult
 * @typedef {Parameters<typeof defaultMint>[0]} JobKoreaSubmitEnv
 * @typedef {{
 *   preview?: boolean;
 *   withBrowserSession?: typeof defaultWithBrowserSession;
 *   mint?: typeof defaultMint;
 *   budgetMs?: number;
 *   stepTimeoutMs?: number;
 *   clock?: () => number;
 * }} JobKoreaSubmitOptions
 * @typedef {{
 *   preSubmitDialogs: string[];
 *   postSubmitText: () => string;
 *   attach: (targetPage: unknown) => void;
 *   acceptOnSubmit: () => void;
 * }} DialogController
 */

/**
 * Handles JS alert/confirm/prompt dialogs across posting and OnPass popup pages.
 * Pre-submit dialogs are dismissed (never accepted) and recorded for classification;
 * once clicking 지원하기, dialogs are accepted and appended for confirmation matching.
 * @returns {DialogController}
 */
function createDialogController() {
  /** @type {'dismiss' | 'accept'} */
  let mode = 'dismiss';
  /** @type {string[]} */
  const preSubmitDialogs = [];
  let postSubmitText = '';
  const attached = new WeakSet();

  /** @param {unknown} targetPage */
  const attach = (targetPage) => {
    const target = /** @type {{ on?: Function } | null | undefined} */ (targetPage);
    if (!target || typeof target.on !== 'function' || attached.has(target)) return;
    attached.add(target);
    target.on(
      'dialog',
      (
        /** @type {{ message?: () => unknown; accept?: () => Promise<unknown>; dismiss?: () => Promise<unknown> }} */ dialog
      ) => {
        const msg =
          typeof dialog?.message === 'function' ? String(dialog.message() || '').trim() : '';
        if (mode === 'accept') {
          if (msg) postSubmitText += ` ${msg}`;
          if (typeof dialog?.accept === 'function') void dialog.accept().catch(() => {});
          return;
        }
        if (msg && preSubmitDialogs.length < MAX_PRE_SUBMIT_DIALOGS) {
          preSubmitDialogs.push(msg);
        }
        if (typeof dialog?.dismiss === 'function') void dialog.dismiss().catch(() => {});
      }
    );
  };

  return {
    preSubmitDialogs,
    postSubmitText: () => postSubmitText,
    attach,
    acceptOnSubmit: () => {
      mode = 'accept';
    },
  };
}

/**
 * @param {JobKoreaSubmitEnv} env
 * @param {string} jobId `jobkorea-<GI_No>` or the bare GI_No
 * @param {JobKoreaSubmitOptions} [options]
 * @returns {Promise<SubmitResult>}
 */
export async function submitJobKoreaApplication(env, jobId, options = {}) {
  const {
    preview = false,
    withBrowserSession = defaultWithBrowserSession,
    mint = defaultMint,
    budgetMs = SUBMIT_BUDGET_MS,
    stepTimeoutMs = STEP_TIMEOUT_MS,
    clock = Date.now,
  } = options;
  const giNo = String(jobId).match(/\d+/)?.[0];
  if (!giNo) return failure(`JobKorea posting id is missing in ${jobId}`);
  const deadlineAt = clock() + budgetMs;
  /** @param {string} next */
  const assertOpen = (next) => {
    if (clock() >= deadlineAt) {
      throw new Error(`JobKorea application window closed before ${next}`);
    }
  };
  const work = withBrowserSession(
    env,
    async (browser) => {
      assertOpen('the login started');
      /** @type {typeof defaultWithBrowserSession} */
      const sameBrowser = (_env, fn) => fn(browser);
      const session = await mint(env, { withBrowserSession: sameBrowser, assertOpen });
      assertOpen('the posting page opened');
      const context = await browser.createBrowserContext();
      const dialogs = createDialogController();
      try {
        const page = await context.newPage();
        dialogs.attach(page);
        if (typeof page.on === 'function') {
          page.on('popup', (popup) => {
            if (!popup) return;
            dialogs.attach(popup);
            void restrictToJobKorea(popup, BLOCKED_RESOURCE_TYPES).catch(() => {});
          });
        }
        await restrictToJobKorea(page, BLOCKED_RESOURCE_TYPES);
        await page.setCookie(...toJobKoreaBrowserCookies(session));
        assertOpen('the posting page navigated');
        await page.goto(`${JOBKOREA_POSTING_URL}/${giNo}`, {
          waitUntil: 'domcontentloaded',
          timeout: Math.min(stepTimeoutMs, Math.max(1_000, deadlineAt - clock())),
        });
        return await applyOnPostingPage(browser, page, {
          giNo,
          preview,
          timeoutMs: stepTimeoutMs,
          dialogs,
          assertOpen,
        });
      } finally {
        await settleWithin(context.close(), CLEANUP_TIMEOUT_MS);
      }
    },
    { assertOpen }
  );
  const outcome = await settleWithin(
    work.then(
      (result) => ({ result }),
      (error) => ({ error })
    ),
    budgetMs
  );
  if (outcome === null) return failure(`JobKorea application gave up after ${budgetMs} ms`);
  if ('error' in outcome) {
    const { error } = outcome;
    const result = failure(error instanceof Error ? error.message : String(error));
    return /** @type {{ code?: unknown } | null} */ (error)?.code === JOBKOREA_2FA_REQUIRED
      ? { ...result, code: JOBKOREA_2FA_REQUIRED }
      : result;
  }
  return outcome.result;
}

/**
 * @param {Pick<import('@cloudflare/puppeteer').Browser, 'targets'>} browser
 * @param {import('./jobkorea-apply-page.js').ApplyPage} page
 * @param {{ giNo?: string; preview?: boolean; timeoutMs?: number; dialogs?: DialogController; assertOpen?: (next: string) => void }} [options] `timeoutMs` bounds each wait
 * @returns {Promise<SubmitResult>}
 */
export async function applyOnPostingPage(
  browser,
  page,
  {
    giNo,
    preview = false,
    timeoutMs = STEP_TIMEOUT_MS,
    dialogs = createDialogController(),
    assertOpen = () => {},
  } = {}
) {
  dialogs.attach(page);
  const currentUrl = typeof page.url === 'function' ? String(page.url() || '') : '';
  const urlGno = parsePostingGnoFromUrl(currentUrl);
  const requestedGno = typeof giNo === 'string' ? (giNo.match(/\d+/)?.[0] ?? null) : null;
  const targetGno = requestedGno || urlGno;
  if (!targetGno) {
    return failure(`JobKorea target posting id missing (page URL: ${currentUrl || 'unknown'})`);
  }
  if (requestedGno && urlGno && urlGno !== requestedGno) {
    return failure(
      `JobKorea posting page redirected to ${urlGno} instead of requested ${requestedGno}`
    );
  }
  if (currentUrl && /\/Login\b/i.test(currentUrl)) {
    return failure(`JobKorea redirected to login page (${currentUrl})`);
  }

  const readPostingMeta = async () => {
    const html = typeof page.content === 'function' ? await page.content().catch(() => '') : '';
    return parseJobKoreaPostingMeta(html, targetGno);
  };
  let postingMeta = await readPostingMeta();

  // Inspect DOM controls before short-circuiting on flight receptionOptions so already-applied
  // and closed postings always resolve accurately instead of turning into manual handoffs.
  const apply = await waitFor(() => findPostingApplyControl(page), timeoutMs);
  if (apply?.kind === 'applied') return alreadyApplied();

  if (!postingMeta.jobSubId && postingMeta.receptionTypes.length === 0) {
    const hydratedMeta = await readPostingMeta();
    if (hydratedMeta.jobSubId || hydratedMeta.receptionTypes.length > 0) {
      postingMeta = hydratedMeta;
    }
  }

  if (apply?.kind === 'non_immediate') {
    if (DIALOG_SKIP_TEXT.test(apply.text)) {
      return skipped(`JobKorea reported: ${apply.text.slice(0, 120)}`, { applyMode: 'closed' });
    }
    return skipped('the posting offers no 즉시지원 (homepage or email application)', {
      applyMode: 'non_immediate',
      targetUrl: postingMeta.homepageUrl,
    });
  }

  if (apply?.kind === 'homepage') {
    return skipped('the posting offers no 즉시지원 (homepage or email application)', {
      applyMode: 'homepage',
      targetUrl: postingMeta.homepageUrl,
    });
  }

  if (!apply) {
    const pageBody = await bodyText(page).catch(() => '');
    if (ALREADY_APPLIED_TEXT.test(pageBody)) return alreadyApplied();
    if (postingMeta.receptionTypes.length > 0 && !postingMeta.receptionTypes.includes('ONLINE')) {
      const mode = postingMeta.receptionTypes.includes('HOMEPAGE')
        ? 'homepage'
        : postingMeta.receptionTypes.includes('EMAIL')
          ? 'email'
          : 'non_immediate';
      return skipped('the posting offers no 즉시지원 (homepage or email application)', {
        applyMode: mode,
        targetUrl: postingMeta.homepageUrl,
      });
    }
    return classifyPreSubmitOutcome(
      'JobKorea posting apply button did not load',
      dialogs.preSubmitDialogs,
      pageBody
    );
  }

  // Secondary fail-closed guard: even if an unexpected immediate button matched, refuse to click
  // when the target posting's own receptionOptions exclude ONLINE.
  if (postingMeta.receptionTypes.length > 0 && !postingMeta.receptionTypes.includes('ONLINE')) {
    const mode = postingMeta.receptionTypes.includes('HOMEPAGE')
      ? 'homepage'
      : postingMeta.receptionTypes.includes('EMAIL')
        ? 'email'
        : 'non_immediate';
    return skipped('the posting offers no 즉시지원 (homepage or email application)', {
      applyMode: mode,
      targetUrl: postingMeta.homepageUrl,
    });
  }

  if (!apply.selector) {
    return failure('JobKorea immediate apply control has no clickable selector');
  }
  const expectedOnPassIds = buildExpectedOnPassIds(targetGno, postingMeta.jobSubId);

  assertOpen('즉시지원 was clicked');
  await page.click(apply.selector);
  const onPass = await openOnPass(browser, page, timeoutMs);
  if (!onPass) {
    return classifyPreSubmitOutcome(
      'the OnPass popup did not open after 즉시지원',
      dialogs.preSubmitDialogs
    );
  }
  const onPassUrl = typeof onPass.url === 'function' ? String(onPass.url() || '') : '';
  if (!isExpectedOnPassUrl(onPassUrl, expectedOnPassIds)) {
    return failure(
      `OnPass popup target mismatch for ${targetGno}: opened ${onPassUrl || 'unknown URL'}`
    );
  }
  const owner = 'frames' in onPass ? onPass : onPass.page();
  dialogs.attach(owner);
  const submit = await waitFor(() => findControl(onPass, SUBMIT_TEXT), timeoutMs);
  const popupBody = await bodyText(onPass).catch(() => '');
  const customForm = CUSTOM_FORM_TEXT.test(popupBody);
  const popupTitle = await onPass.evaluate(() => document.title, undefined).catch(() => '');
  if (preview) {
    return {
      success: false,
      preview: true,
      status: 'preview',
      platform: 'jobkorea',
      onPassReached: true,
      popupTitle,
      submitControl: Boolean(submit),
      customForm,
      networkWrite: false,
    };
  }
  if (customForm) {
    return skipped('the posting asks for a company form or screening questions', {
      customForm: true,
    });
  }
  if (!submit) {
    return classifyPreSubmitOutcome(
      'the OnPass popup shows no 지원하기 button',
      dialogs.preSubmitDialogs,
      popupBody
    );
  }
  // JobKorea may confirm or report through a JS dialog, which would otherwise block the page.
  assertOpen('지원하기 was clicked');
  dialogs.acceptOnSubmit();
  await onPass.click(submit.selector);
  const confirmed = await waitFor(
    async () =>
      SUBMITTED_TEXT.test(`${dialogs.postSubmitText()} ${await bodyText(onPass).catch(() => '')}`)
        ? true
        : null,
    timeoutMs
  );
  if (!confirmed) return failure('JobKorea did not confirm the application (지원완료)');
  return { success: true, platform: 'jobkorea', platformResponse: { popupTitle, onPassUrl } };
}

/**
 * @param {string} fallbackError
 * @param {string[]} preSubmitDialogs
 * @param {string} [pageBody]
 * @returns {SubmitResult}
 */
function classifyPreSubmitOutcome(fallbackError, preSubmitDialogs, pageBody = '') {
  const preDialog = preSubmitDialogs.join(' ').trim();
  if (ALREADY_APPLIED_TEXT.test(`${preDialog} ${pageBody}`)) return alreadyApplied();
  if (DIALOG_SKIP_TEXT.test(preDialog)) {
    return skipped(`JobKorea reported: ${preDialog.slice(0, 120)}`);
  }
  if (preDialog) {
    return failure(`${fallbackError} (dialog: ${preDialog.slice(0, 120)})`);
  }
  return failure(fallbackError);
}

/**
 * @returns {SubmitResult}
 */
function alreadyApplied() {
  return {
    success: false,
    alreadyApplied: true,
    status: 'already_applied',
    platform: 'jobkorea',
  };
}

/**
 * @param {string} reason
 * @param {{ applyMode?: string; targetUrl?: string | null; customForm?: boolean }} [extra]
 * @returns {SubmitResult}
 */
function skipped(reason, extra = {}) {
  return {
    success: false,
    skipped: true,
    status: 'skipped',
    platform: 'jobkorea',
    ...(extra.applyMode ? { applyMode: extra.applyMode } : {}),
    ...(extra.customForm ? { customForm: true } : {}),
    ...(extra.targetUrl ? { targetUrl: extra.targetUrl } : {}),
    error: `Skipped: ${reason}`,
  };
}

/**
 * @param {string} error
 * @returns {SubmitResult}
 */
function failure(error) {
  return { success: false, platform: 'jobkorea', error };
}
