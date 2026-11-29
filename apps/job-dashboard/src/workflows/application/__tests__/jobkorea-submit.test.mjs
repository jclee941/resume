import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyOnPostingPage, submitJobKoreaApplication } from '../jobkorea-submit.js';

const POSTING_URL = 'https://www.jobkorea.co.kr/Recruit/GI_Read/50369787';
const ONPASS_URL = 'https://www.jobkorea.co.kr/Recruit/OnPass?GI_No=50369787';

/**
 * A page whose evaluate runs the real in-page function against a minimal document.
 */
class FakePage {
  /** @param {{ url: string; title?: string; controls: string[]; body?: string; readError?: Error }} state */
  constructor(state) {
    this.state = state;
    /** @type {string[]} */
    this.clicks = [];
    /** @type {(text: string) => void} */
    this.onClick = () => {};
    /** @type {Map<string, Function[]>} */
    this.listeners = new Map();
  }
  url() {
    return this.state.url;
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
    globalThis.document = {
      title: this.state.title ?? '',
      body: { innerText: this.state.body ?? '' },
      querySelectorAll: () =>
        this.state.controls.map((text) => ({
          innerText: text,
          getBoundingClientRect: () => ({ width: 10, height: 10 }),
          setAttribute: () => {},
        })),
    };
    try {
      return fn(arg);
    } finally {
      globalThis.document = previous;
    }
  }
  async click(selector) {
    const text = this.state.controls[Number(selector.match(/"(\d+)"/)?.[1])];
    this.clicks.push(text);
    this.onClick(text);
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
