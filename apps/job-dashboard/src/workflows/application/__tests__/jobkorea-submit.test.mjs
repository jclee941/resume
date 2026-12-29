import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildExpectedOnPassIds,
  isExpectedOnPassUrl,
  openOnPass,
  parseJobKoreaPostingMeta,
} from '../jobkorea-apply-page.js';
import { applyOnPostingPage, submitJobKoreaApplication } from '../jobkorea-submit.js';
import { submitToJobKorea } from '../application-submitters.js';

const POSTING_URL = 'https://www.jobkorea.co.kr/Recruit/GI_Read/50369787';
const ONPASS_URL = 'https://www.jobkorea.co.kr/Recruit/OnPass?GI_No=50369787';

/**
 * A page whose evaluate runs the real in-page function against a minimal document.
 */
class FakePage {
  /**
   * @param {{
   *   url: string;
   *   title?: string;
   *   controls: Array<string | { text: string; sentry?: string; inRecommend?: boolean; inSidebar?: boolean }>;
   *   body?: string;
   *   html?: string;
   *   isNextLayout?: boolean;
   *   readError?: Error;
   * }} state
   */
  constructor(state) {
    this.state = state;
    /** @type {string[]} */
    this.clicks = [];
    /** @type {number[]} */
    this.clickedIndexes = [];
    /** @type {(text: string, index: number) => void} */
    this.onClick = () => {};
    /** @type {Map<string, Function[]>} */
    this.listeners = new Map();
  }
  url() {
    return this.state.url;
  }
  async content() {
    return this.state.html ?? '';
  }
  frames() {
    return [];
  }
  on(event, handler) {
    const handlers = this.listeners.get(event) ?? [];
    handlers.push(handler);
    this.listeners.set(event, handlers);
  }
  emit(event, payload) {
    for (const handler of this.listeners.get(event) ?? []) {
      handler(payload);
    }
  }
  async evaluate(fn, arg) {
    if (arg === undefined && this.state.readError) {
      throw this.state.readError;
    }
    const previous = globalThis.document;
    const normalized = this.state.controls.map((entry) =>
      typeof entry === 'string' ? { text: entry } : entry
    );
    const hasNextLayout =
      this.state.isNextLayout ??
      normalized.some((c) => c.sentry === 'ApplyButton' || c.inRecommend || c.inSidebar);
    globalThis.document = {
      title: this.state.title ?? '',
      body: { innerText: this.state.body ?? '' },
      querySelector: (selector) => {
        if (hasNextLayout && /ApplyButton|JobInfo|BaseSidebar|recommended-section/.test(selector)) {
          return {};
        }
        return null;
      },
      querySelectorAll: () =>
        normalized.map((entry) => ({
          innerText: entry.text,
          getBoundingClientRect: () => ({ width: 10, height: 10 }),
          setAttribute: () => {},
          getAttribute: (name) =>
            name === 'data-sentry-component' ? (entry.sentry ?? null) : null,
          closest: (selector) => {
            if (entry.inRecommend && /recommended-section|AIRecommend/.test(selector)) return {};
            if (entry.inSidebar && /JobInfo|BaseSidebar/.test(selector)) return {};
            return null;
          },
        })),
    };
    try {
      return fn(arg);
    } finally {
      globalThis.document = previous;
    }
  }
  async click(selector) {
    const index = Number(selector.match(/"(\d+)"/)?.[1]);
    const entry = this.state.controls[index];
    const text = typeof entry === 'string' ? entry : (entry?.text ?? '');
    this.clicks.push(text);
    this.clickedIndexes.push(index);
    this.onClick(text, index);
  }
}

/**
 * @param {{ postingControls: string[]; popupBody?: string; confirms?: boolean }} options
 */
function scenario({ postingControls, popupBody = '이력서 선택', confirms = true }) {
  const posting = new FakePage({ url: POSTING_URL, controls: postingControls });
  const popup = new FakePage({
    url: ONPASS_URL,
    title: '즉시지원 | 잡코리아',
    controls: ['취소', '지원하기'],
    body: popupBody,
  });
  let popupOpen = false;
  posting.onClick = (text) => {
    if (/즉시\s*지원/.test(text)) popupOpen = true;
  };
  popup.onClick = (text) => {
    if (text === '지원하기' && confirms) popup.state.body = '지원완료 되었습니다';
  };
  const browser = {
    targets: () => (popupOpen ? [{ url: () => ONPASS_URL, page: async () => popup }] : []),
  };
  return { posting, popup, browser };
}

const FAST = { timeoutMs: 50 };

test('preview stops at the OnPass popup without clicking 지원하기', async () => {
  const { posting, popup, browser } = scenario({ postingControls: ['스크랩', '즉시 지원'] });
  const result = await applyOnPostingPage(browser, posting, { preview: true, ...FAST });

  assert.equal(result.status, 'preview');
  assert.equal(result.onPassReached, true);
  assert.equal(result.popupTitle, '즉시지원 | 잡코리아');
  assert.equal(result.submitControl, true);
  assert.equal(result.success, false);
  assert.deepEqual(posting.clicks, ['즉시 지원']);
  assert.deepEqual(popup.clicks, []);
});

test('applies through 즉시지원 and 지원하기 and succeeds on 지원완료', async () => {
  const { posting, popup, browser } = scenario({ postingControls: ['즉시지원'] });
  const result = await applyOnPostingPage(browser, posting, FAST);

  assert.equal(result.success, true);
  assert.deepEqual(popup.clicks, ['지원하기']);
});

test('an unconfirmed submit is a failure, not an application', async () => {
  const { posting, browser } = scenario({ postingControls: ['즉시지원'], confirms: false });
  const result = await applyOnPostingPage(browser, posting, FAST);

  assert.equal(result.success, false);
  assert.match(String(result.error), /did not confirm/);
});

test('a posting without 즉시지원 is skipped and nothing is clicked', async () => {
  const { posting, browser } = scenario({ postingControls: ['홈페이지 지원', '스크랩'] });
  const result = await applyOnPostingPage(browser, posting, FAST);

  assert.equal(result.success, false);
  assert.equal(result.status, 'skipped');
  assert.deepEqual(posting.clicks, []);
});

test('a posting already applied to is reported as such', async () => {
  const { posting, browser } = scenario({ postingControls: ['지원완료'] });
  const result = await applyOnPostingPage(browser, posting, FAST);

  assert.equal(result.alreadyApplied, true);
  assert.deepEqual(posting.clicks, []);
});

test('a posting that asks for a company form is skipped before 지원하기', async () => {
  const { posting, popup, browser } = scenario({
    postingControls: ['즉시지원'],
    popupBody: '자사양식 다운로드 후 첨부해 주세요',
  });
  const result = await applyOnPostingPage(browser, posting, FAST);

  assert.equal(result.status, 'skipped');
  assert.deepEqual(popup.clicks, []);
});

test('logs in inside the applying browser and opens the posting with that login', async () => {
  const { posting, browser } = scenario({ postingControls: ['지원완료'] });
  /** @type {string[]} */
  const events = [];
  Object.assign(posting, {
    setRequestInterception: async () => {},
    setCookie: async (...cookies) => void events.push(`cookies:${cookies.length}`),
    goto: async (url) => void events.push(`goto:${url}`),
  });
  const contextBrowser = {
    ...browser,
    createBrowserContext: async () => ({
      newPage: async () => posting,
      close: async () => void events.push('context-closed'),
    }),
  };
  const result = await submitJobKoreaApplication({}, 'jobkorea-50369787', {
    withBrowserSession: async (_env, fn) => fn(contextBrowser),
    mint: async (_env, { withBrowserSession }) =>
      withBrowserSession(_env, async (used) => {
        assert.equal(used, contextBrowser);
        events.push('login');
        return 'JK_SID=1; JK_AUTH=2';
      }),
  });

  assert.equal(result.alreadyApplied, true);
  assert.deepEqual(events.slice(0, 3), ['login', 'cookies:2', `goto:${POSTING_URL}`]);
  assert.equal(events.at(-1), 'context-closed');
});

function createDialogRecorder(message) {
  const counts = { accept: 0, dismiss: 0 };
  return {
    counts,
    dialog: {
      message: () => message,
      accept: async () => {
        counts.accept += 1;
      },
      dismiss: async () => {
        counts.dismiss += 1;
      },
    },
  };
}

test('dismisses and classifies pre-submit dialogs before OnPass or 지원하기', async () => {
  const closed = createDialogRecorder('공고가 마감되어 지원이 불가능합니다.');
  const posting = new FakePage({ url: POSTING_URL, controls: ['즉시지원'] });
  posting.onClick = () => posting.emit('dialog', closed.dialog);
  const closedResult = await applyOnPostingPage({ targets: () => [] }, posting, FAST);
  assert.equal(closedResult.success, false);
  assert.equal(closedResult.status, 'skipped');
  assert.match(String(closedResult.error), /마감/);
  assert.deepEqual(closed.counts, { accept: 0, dismiss: 1 });

  for (const [message, expected] of [
    ['이미 지원한 공고입니다.', { status: 'already_applied', alreadyApplied: true }],
    [
      '일시적 오류가 발생했습니다.',
      { status: undefined, error: /dialog: 일시적 오류가 발생했습니다\./ },
    ],
  ]) {
    const { counts, dialog } = createDialogRecorder(message);
    const { posting: p, popup, browser } = scenario({ postingControls: ['즉시지원'] });
    popup.state.controls = [];
    const origEval = popup.evaluate.bind(popup);
    let emitted = false;
    popup.evaluate = async (fn, arg) => {
      if (!emitted) {
        emitted = true;
        popup.emit('dialog', dialog);
      }
      return origEval(fn, arg);
    };
    const result = await applyOnPostingPage(browser, p, FAST);
    assert.deepEqual(counts, { accept: 0, dismiss: 1 });
    assert.equal(result.status, expected.status);
    if (expected.alreadyApplied) assert.equal(result.alreadyApplied, true);
    if (expected.error) assert.match(String(result.error), expected.error);
  }
});

test('accepts a post-submit dialog after 지원하기 and confirms 지원완료', async () => {
  const { counts, dialog } = createDialogRecorder('지원완료 되었습니다');
  const { posting, popup, browser } = scenario({
    postingControls: ['즉시지원'],
    confirms: false,
  });
  popup.onClick = (text) => {
    if (text === '지원하기') popup.emit('dialog', dialog);
  };

  const result = await applyOnPostingPage(browser, posting, FAST);

  assert.equal(result.success, true);
  assert.deepEqual(counts, { accept: 1, dismiss: 0 });
});

test('returns clean failure when reading OnPass body or title times out without submit button', async () => {
  const { posting, popup, browser } = scenario({ postingControls: ['즉시지원'] });
  popup.state.controls = [];
  popup.state.readError = new Error('Runtime.callFunctionOn timed out');

  const result = await applyOnPostingPage(browser, posting, FAST);

  assert.equal(result.success, false);
  assert.equal(result.platform, 'jobkorea');
  assert.equal(result.error, 'the OnPass popup shows no 지원하기 button');
});

test('wires dialog dismissal and request filtering immediately on popup creation', async () => {
  const { counts, dialog } = createDialogRecorder('공고가 마감되어 지원이 불가능합니다.');
  const events = [];
  const posting = new FakePage({ url: POSTING_URL, controls: ['즉시지원'] });
  const popup = new FakePage({ url: ONPASS_URL, title: '즉시지원 | 잡코리아', controls: [] });
  popup.setRequestInterception = async (enabled) => {
    events.push(`popup-intercept:${enabled}`);
  };
  let popupOpen = false;
  posting.onClick = () => {
    popupOpen = true;
    posting.emit('popup', popup);
    popup.emit('dialog', dialog);
  };
  Object.assign(posting, {
    setRequestInterception: async () => {},
    setCookie: async () => {},
    goto: async () => {},
  });
  const contextBrowser = {
    targets: () => (popupOpen ? [{ url: () => ONPASS_URL, page: async () => popup }] : []),
    createBrowserContext: async () => ({
      newPage: async () => posting,
      close: async () => {},
    }),
  };

  const result = await submitJobKoreaApplication({}, 'jobkorea-50369787', {
    withBrowserSession: async (_env, fn) => fn(contextBrowser),
    mint: async () => 'JK_SID=1',
    stepTimeoutMs: FAST.timeoutMs,
  });

  assert.equal(result.status, 'skipped');
  assert.match(String(result.error), /마감/);
  assert.deepEqual(counts, { accept: 0, dismiss: 1 });
  assert.deepEqual(events, ['popup-intercept:true']);
});

test('never clicks an AIRecommendCard 즉시 지원 button on a homepage-only Next.js posting', async () => {
  const flightChunk = JSON.stringify(
    '{"reception":{"receptionOptions":[{"type":"HOMEPAGE","contents":["https://careers.example.com/apply"]}]},"extension":{"common":{"jobId":50000001,"jobSubId":51000001}}}'
  );
  const posting = new FakePage({
    url: 'https://www.jobkorea.co.kr/Recruit/GI_Read/50000001',
    html: `<script>self.__next_f.push([1,${flightChunk}])</script>`,
    controls: [
      { text: '즉시 지원', inRecommend: true },
      { text: '홈페이지 지원', sentry: 'ApplyButton', inSidebar: true },
    ],
  });
  const popup = new FakePage({
    url: 'https://www.jobkorea.co.kr/Recruit/OnPass?gNo=50000002&Pass_Match=1',
    title: '즉시지원 | 잡코리아',
    controls: ['지원하기'],
    body: '이력서 선택',
  });
  let popupOpen = false;
  posting.onClick = () => {
    popupOpen = true;
  };
  const browser = {
    targets: () => (popupOpen ? [{ url: () => popup.url(), page: async () => popup }] : []),
  };

  const result = await applyOnPostingPage(browser, posting, FAST);

  assert.equal(result.success, false);
  assert.equal(result.status, 'skipped');
  assert.equal(result.applyMode, 'homepage');
  assert.equal(result.targetUrl, 'https://careers.example.com/apply');
  assert.deepEqual(posting.clicks, []);
  assert.deepEqual(popup.clicks, []);
});

test('clicks only the primary ApplyButton (not AIRecommendCard) and accepts jobSubId OnPass URL', async () => {
  const flightChunk = JSON.stringify(
    '{"reception":{"receptionOptions":[{"type":"ONLINE","contents":null}]},"extension":{"common":{"jobId":50000002,"jobSubId":51000002}}}'
  );
  const posting = new FakePage({
    url: 'https://www.jobkorea.co.kr/Recruit/GI_Read/50000002',
    html: `<script>self.__next_f.push([1,${flightChunk}])</script>`,
    controls: [
      { text: '즉시 지원', inRecommend: true },
      { text: '즉시 지원', inRecommend: true },
      { text: '즉시 지원', sentry: 'ApplyButton', inSidebar: true },
    ],
  });
  const popup = new FakePage({
    url: 'https://www.jobkorea.co.kr/Recruit/OnPass?giNo=51000002&Pass_Match=1&pass_chk=1',
    title: '즉시지원 | 잡코리아',
    controls: ['지원하기'],
    body: '이력서 선택',
  });
  let popupOpen = false;
  posting.onClick = (_text, index) => {
    if (index === 2) popupOpen = true;
  };
  popup.onClick = (text) => {
    if (text === '지원하기') popup.state.body = '지원완료 되었습니다';
  };
  const browser = {
    targets: () => (popupOpen ? [{ url: () => popup.url(), page: async () => popup }] : []),
  };

  const result = await applyOnPostingPage(browser, posting, FAST);

  assert.equal(result.success, true);
  assert.deepEqual(posting.clickedIndexes, [2]);
  assert.deepEqual(popup.clicks, ['지원하기']);
});

test('skips homepage-only Next.js DOM ApplyButton even when flight payload is absent', async () => {
  const posting = new FakePage({
    url: 'https://www.jobkorea.co.kr/Recruit/GI_Read/50000001',
    controls: [
      { text: '즉시 지원', inRecommend: true },
      { text: '즉시 지원' }, // stray button outside sidebar on a Next.js layout
      { text: '홈페이지 지원', sentry: 'ApplyButton', inSidebar: true },
    ],
  });

  const result = await applyOnPostingPage({ targets: () => [] }, posting, FAST);

  assert.equal(result.success, false);
  assert.equal(result.status, 'skipped');
  assert.equal(result.applyMode, 'homepage');
  assert.deepEqual(posting.clicks, []);
});

test('fails closed when OnPass popup opens for a different posting id and never clicks 지원하기', async () => {
  const posting = new FakePage({
    url: 'https://www.jobkorea.co.kr/Recruit/GI_Read/50000001',
    controls: [{ text: '즉시 지원', sentry: 'ApplyButton', inSidebar: true }],
  });
  const wrongPopup = new FakePage({
    url: 'https://www.jobkorea.co.kr/Recruit/OnPass?gNo=50000002&Pass_Match=1&pass_chk=1',
    title: '즉시지원 | 잡코리아',
    controls: ['지원하기'],
    body: '이력서 선택',
  });
  let popupOpen = false;
  posting.onClick = () => {
    popupOpen = true;
  };
  const browser = {
    targets: () =>
      popupOpen ? [{ url: () => wrongPopup.url(), page: async () => wrongPopup }] : [],
  };

  const result = await applyOnPostingPage(browser, posting, FAST);

  assert.equal(result.success, false);
  assert.match(String(result.error), /OnPass popup target mismatch/);
  assert.deepEqual(wrongPopup.clicks, []);
});

test('parseJobKoreaPostingMeta and isExpectedOnPassUrl validate ids and receptionOptions', () => {
  const html = `<script>self.__next_f.push([1,${JSON.stringify(
    '{"reception":{"receptionOptions":[{"type":"HOMEPAGE","contents":["https://careers.example.com/rcrut"]}]},"extension":{"common":{"jobId":50000001,"jobSubId":51000001}}}'
  )}])</script>`;
  const meta = parseJobKoreaPostingMeta(html, '50000001');
  assert.deepEqual(meta, {
    jobSubId: '51000001',
    receptionTypes: ['HOMEPAGE'],
    homepageUrl: 'https://careers.example.com/rcrut',
  });

  const expected = buildExpectedOnPassIds('50000001', meta.jobSubId);
  assert.equal(
    isExpectedOnPassUrl('https://www.jobkorea.co.kr/Recruit/OnPass?giNo=51000001', expected),
    true
  );
  assert.equal(
    isExpectedOnPassUrl('https://www.jobkorea.co.kr/Recruit/OnPass?gNo=50000001', expected),
    true
  );
  assert.equal(
    isExpectedOnPassUrl('https://www.jobkorea.co.kr/Recruit/OnPass?gNo=50000002', expected),
    false
  );
  assert.equal(
    isExpectedOnPassUrl('https://www.jobkorea.co.kr/Recruit/OnPass?Pass_Match=1', expected),
    false
  );
  assert.equal(
    isExpectedOnPassUrl('https://www.jobkorea.co.kr/Recruit/OnPass?gNo=50000001', new Set()),
    false
  );
  assert.equal(
    isExpectedOnPassUrl(
      'https://www.jobkorea.co.kr/Login/Login_Tot.asp?re_url=/Recruit/OnPass&gNo=50000001',
      expected
    ),
    false
  );
  assert.equal(
    isExpectedOnPassUrl('https://evil.example/Recruit/OnPass?gNo=50000001', expected),
    false
  );
  assert.equal(
    isExpectedOnPassUrl(
      'https://www.jobkorea.co.kr/Recruit/OnPass?gNo=50000001,50000002',
      expected
    ),
    false
  );
  assert.equal(
    isExpectedOnPassUrl(
      'https://www.jobkorea.co.kr/Recruit/OnPass?gNo=bad&giNo=51000001',
      expected
    ),
    false
  );
  assert.equal(
    isExpectedOnPassUrl('https://www.jobkorea.co.kr/recruit/onpass?giNo=51000001', expected),
    true
  );
});

test('parseJobKoreaPostingMeta scopes to targetGno, handles quoted/intervening keys and string contents', () => {
  const otherPosting =
    '{"reception":{"receptionOptions":[{"type":"HOMEPAGE","contents":"https://other.example.com/apply"}]},"extension":{"common":{"jobId":99999999,"jobSubId":98888888}}}';
  const targetPosting =
    '{"reception":{"receptionOptions":[{"type":"ONLINE","contents":null},{"type":"HOMEPAGE","contents":"https://careers.example.com/direct"}]},"extension":{"common":{"jobId":"50000001","workspaceId":null,"jobSubId":"51000001"}}}';
  const html = `<script>self.__next_f.push([1,${JSON.stringify(`${otherPosting},${targetPosting}`)}])</script>`;

  assert.deepEqual(parseJobKoreaPostingMeta(html, '50000001'), {
    jobSubId: '51000001',
    receptionTypes: ['ONLINE', 'HOMEPAGE'],
    homepageUrl: 'https://careers.example.com/direct',
  });
  assert.deepEqual(parseJobKoreaPostingMeta(html, '77777777'), {
    jobSubId: null,
    receptionTypes: [],
    homepageUrl: null,
  });

  // A posting AFTER targetGno must never overwrite targetGno's receptionOptions, and a lightweight
  // reference or nested sibling object must never capture a neighboring posting's jobSubId.
  const targetThenOther =
    '{"ref":{"meta":{"x":1},"jobId":50000001}},' +
    '{"reception":{"receptionOptions":[{"type":"ONLINE","contents":null}]},"extension":{"common":{"nested":{"ok":true},"jobId":50000001,"jobSubId":51000001}}},' +
    '{"reception":{"receptionOptions":[{"type":"HOMEPAGE","contents":["https://after.example.com/apply"]}]},"extension":{"common":{"jobId":50000002,"jobSubId":51000002}}}';
  assert.deepEqual(
    parseJobKoreaPostingMeta(
      `<script>self.__next_f.push([1,${JSON.stringify(targetThenOther)}])</script>`,
      '50000001'
    ),
    {
      jobSubId: '51000001',
      receptionTypes: ['ONLINE'],
      homepageUrl: null,
    }
  );

  // Target posting without receptionOptions/jobSubId must not steal from neighboring postings.
  const isolatedTarget =
    '{"reception":{"receptionOptions":[{"type":"HOMEPAGE","contents":["https://before.example.com/apply"]}]},"extension":{"common":{"jobId":88888888,"jobSubId":89999999}}},' +
    '{"extension":{"common":{"jobId":50000003}}},' +
    '{"extension":{"common":{"jobId":50000004,"jobSubId":51000004}}}';
  assert.deepEqual(
    parseJobKoreaPostingMeta(
      `<script>self.__next_f.push([1,${JSON.stringify(isolatedTarget)}])</script>`,
      '50000003'
    ),
    {
      jobSubId: null,
      receptionTypes: [],
      homepageUrl: null,
    }
  );
});

test('closed homepage-only posting resolves as closed skip and never becomes a manual handoff', async () => {
  const flightChunk = JSON.stringify(
    '{"reception":{"receptionOptions":[{"type":"HOMEPAGE","contents":["https://careers.example.com/rcrut"]}]},"extension":{"common":{"jobId":50000001,"jobSubId":51000001}}}'
  );
  const posting = new FakePage({
    url: 'https://www.jobkorea.co.kr/Recruit/GI_Read/50000001',
    html: `<script>self.__next_f.push([1,${flightChunk}])</script>`,
    controls: [{ text: '마감공고', sentry: 'ApplyButton', inSidebar: true }],
  });

  const result = await applyOnPostingPage({ targets: () => [] }, posting, FAST);

  assert.equal(result.success, false);
  assert.equal(result.status, 'skipped');
  assert.equal(result.applyMode, 'closed');
  assert.match(String(result.error), /마감/);

  const submitted = await submitToJobKorea(
    { env: { SESSIONS: { get: async () => null, put: async () => {} } } },
    'jobkorea-50000001',
    null,
    '초안',
    { submitJobKorea: async () => result }
  );
  assert.equal(submitted.requiresBrowserAutomation, undefined);
  assert.equal(submitted.status, 'skipped');
});

test('waits past 대기중 공고 hydration state and allows multi-option ONLINE+HOMEPAGE immediate apply', async () => {
  const flightChunk = JSON.stringify(
    '{"reception":{"receptionOptions":[{"type":"ONLINE","contents":null},{"type":"HOMEPAGE","contents":["https://careers.example.com/apply"]}]},"extension":{"common":{"jobId":50000002,"jobSubId":51000002}}}'
  );
  const posting = new FakePage({
    url: 'https://www.jobkorea.co.kr/Recruit/GI_Read/50000002',
    html: `<script>self.__next_f.push([1,${flightChunk}])</script>`,
    controls: [{ text: '대기중 공고', sentry: 'ApplyButton', inSidebar: true }],
  });
  let polls = 0;
  const origEval = posting.evaluate.bind(posting);
  posting.evaluate = async (fn, arg) => {
    polls += 1;
    if (polls >= 2) {
      posting.state.controls = [{ text: '즉시 지원', sentry: 'ApplyButton', inSidebar: true }];
    }
    return origEval(fn, arg);
  };
  const popup = new FakePage({
    url: 'https://www.jobkorea.co.kr/Recruit/OnPass?giNo=51000002&Pass_Match=1',
    title: '즉시지원 | 잡코리아',
    controls: ['지원하기'],
    body: '이력서 선택',
  });
  let popupOpen = false;
  posting.onClick = () => {
    popupOpen = true;
  };
  popup.onClick = (text) => {
    if (text === '지원하기') popup.state.body = '지원완료 되었습니다';
  };
  const browser = {
    targets: () => (popupOpen ? [{ url: () => popup.url(), page: async () => popup }] : []),
  };

  const result = await applyOnPostingPage(browser, posting, { timeoutMs: 1_500 });

  assert.equal(result.success, true);
  assert.ok(polls >= 2);
  assert.deepEqual(popup.clicks, ['지원하기']);
});

test('missing apply control (timeout / broken page) fails instead of turning into handoff-required', async () => {
  const posting = new FakePage({
    url: 'https://www.jobkorea.co.kr/Recruit/GI_Read/50000001',
    controls: [],
  });

  const result = await applyOnPostingPage({ targets: () => [] }, posting, FAST);

  assert.equal(result.success, false);
  assert.equal(result.skipped, undefined);
  assert.match(String(result.error), /apply button did not load/);

  const submitted = await submitToJobKorea(
    { env: { SESSIONS: { get: async () => null, put: async () => {} } } },
    'jobkorea-50000001',
    null,
    '초안',
    { submitJobKorea: async () => result }
  );
  assert.equal(submitted.requiresBrowserAutomation, undefined);
  assert.equal(submitted.success, false);
});

test('openOnPass scopes to page browserContext targets and ignores null-page targets', async () => {
  const ownPopup = new FakePage({
    url: 'https://www.jobkorea.co.kr/Recruit/OnPass?gNo=50000001',
    controls: [],
  });
  const stalePopup = new FakePage({
    url: 'https://www.jobkorea.co.kr/Recruit/OnPass?gNo=99999999',
    controls: [],
  });
  const posting = new FakePage({
    url: 'https://www.jobkorea.co.kr/Recruit/GI_Read/50000001',
    controls: [],
  });
  posting.browserContext = () => ({
    targets: () => [
      {
        url: () => 'https://www.jobkorea.co.kr/Recruit/OnPass?gNo=50000001',
        page: async () => null,
      },
      { url: () => ownPopup.url(), page: async () => ownPopup },
    ],
  });
  const browser = {
    targets: () => [{ url: () => stalePopup.url(), page: async () => stalePopup }],
  };

  const found = await openOnPass(browser, posting, FAST.timeoutMs);

  assert.equal(found, ownPopup);
});

test('submitToJobKorea converts homepage-only skips to manual handoff preserving external URL', async () => {
  const flightChunk = JSON.stringify(
    '{"reception":{"receptionOptions":[{"type":"HOMEPAGE","contents":["https://careers.example.com/rcrut"]}]},"extension":{"common":{"jobId":50000001,"jobSubId":51000001}}}'
  );
  const posting = new FakePage({
    url: 'https://www.jobkorea.co.kr/Recruit/GI_Read/50000001',
    html: `<script>self.__next_f.push([1,${flightChunk}])</script>`,
    controls: [{ text: '홈페이지 지원', sentry: 'ApplyButton', inSidebar: true }],
  });
  Object.assign(posting, {
    setRequestInterception: async () => {},
    setCookie: async () => {},
    goto: async () => {},
  });
  const contextBrowser = {
    targets: () => [],
    createBrowserContext: async () => ({
      newPage: async () => posting,
      close: async () => {},
    }),
  };
  const origResult = await submitJobKoreaApplication({}, 'jobkorea-50000001', {
    withBrowserSession: async (_env, fn) => fn(contextBrowser),
    mint: async () => 'JK_SID=1',
    stepTimeoutMs: FAST.timeoutMs,
  });
  assert.equal(origResult.status, 'skipped');
  assert.equal(origResult.targetUrl, 'https://careers.example.com/rcrut');

  const handoff = await submitToJobKorea(
    { env: { SESSIONS: { get: async () => null, put: async () => {} } } },
    'jobkorea-50000001',
    null,
    '맞춤 지원 초안',
    {
      job: { sourceUrl: 'https://www.jobkorea.co.kr/Recruit/GI_Read/50000001' },
      submitJobKorea: async () => origResult,
    }
  );
  assert.equal(handoff.success, false);
  assert.equal(handoff.requiresBrowserAutomation, true);
  assert.equal(handoff.networkWrite, false);
  assert.equal(handoff.targetUrl, 'https://careers.example.com/rcrut');
  assert.equal(handoff.coverLetter, '맞춤 지원 초안');
});

test('submitJobKoreaApplication stops clicking once the budget deadline closes', async () => {
  let now = 1_000;
  let clicked = false;
  const posting = new FakePage({
    url: 'https://www.jobkorea.co.kr/Recruit/GI_Read/50000001',
    controls: [{ text: '즉시 지원', sentry: 'ApplyButton', inSidebar: true }],
  });
  posting.onClick = () => {
    clicked = true;
  };
  Object.assign(posting, {
    setRequestInterception: async () => {},
    setCookie: async () => {},
    goto: async () => {
      now += 6_000;
    },
  });
  const contextBrowser = {
    targets: () => [],
    createBrowserContext: async () => ({
      newPage: async () => posting,
      close: async () => {},
    }),
  };

  const result = await submitJobKoreaApplication({}, 'jobkorea-50000001', {
    withBrowserSession: async (_env, fn, opts) => {
      opts?.assertOpen?.('browser acquired');
      return fn(contextBrowser);
    },
    mint: async (_env, opts) => {
      opts?.assertOpen?.('mint');
      return 'JK_SID=1';
    },
    budgetMs: 5_000,
    stepTimeoutMs: FAST.timeoutMs,
    clock: () => now,
  });

  assert.equal(result.success, false);
  assert.equal(clicked, false);
  assert.match(String(result.error), /window closed/i);
});
