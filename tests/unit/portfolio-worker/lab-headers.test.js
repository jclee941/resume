const { createFakeDocument, createFakeElement } = require('../../helpers/fake-dom');

const MODULES = '../../../apps/portfolio/src/scripts/modules';
const IDS = [
  'csp-default',
  'csp-nonce',
  'csp-strict-dynamic',
  'frame-ancestors',
  'hsts',
  'nosniff',
  'referrer',
  'cross-origin',
  'permissions',
  'rate-limit',
];
const CSP = (nonce) =>
  `default-src 'none'; script-src 'self' 'nonce-${nonce}' 'strict-dynamic'; frame-ancestors 'none'`;

function site(nonce, remaining) {
  return {
    'content-security-policy': CSP(nonce),
    'strict-transport-security': 'max-age=63072000; includeSubDomains; preload',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'permissions-policy': 'camera=(), geolocation=(), payment=()',
    'x-ratelimit-limit': '120',
    'x-ratelimit-remaining': String(remaining),
  };
}

let engine;
let initLabHeaders;
beforeAll(async () => {
  engine = await import(`${MODULES}/lab-headers-engine.js`);
  ({ initLabHeaders } = await import(`${MODULES}/lab-headers.js`));
});

function evaluate(first, second) {
  const map = (headers) => engine.normalizeHeaders(Object.entries(headers));
  return engine.evaluateChecks(map(first), map(second));
}
const verdicts = (first, second) =>
  Object.fromEntries(evaluate(first, second).map((check) => [check.id, check.verdict]));

describe('response header checks', () => {
  const first = site('AAAA', 119);
  const second = site('BBBB', 118);

  test('every check is ok for the headers this site sends', () => {
    const result = verdicts(first, second);
    expect(Object.keys(result)).toEqual(IDS);
    expect(new Set(Object.values(result))).toEqual(new Set(['ok']));
  });

  test.each([
    ['csp-default', ['content-security-policy']],
    ['csp-nonce', ['content-security-policy']],
    ['csp-strict-dynamic', ['content-security-policy']],
    ['frame-ancestors', ['content-security-policy', 'x-frame-options']],
    ['hsts', ['strict-transport-security']],
    ['nosniff', ['x-content-type-options']],
    ['referrer', ['referrer-policy']],
    ['cross-origin', ['cross-origin-opener-policy', 'cross-origin-resource-policy']],
    ['permissions', ['permissions-policy']],
    ['rate-limit', ['x-ratelimit-remaining']],
  ])('%s is missing without its header', (id, removed) => {
    const without = { ...first };
    removed.forEach((name) => delete without[name]);
    expect(verdicts(without, second)[id]).toBe('missing');
  });

  test.each([
    [
      'csp-default',
      { 'content-security-policy': CSP('A').replace("default-src 'none'", "default-src 'self'") },
    ],
    ['csp-strict-dynamic', { 'content-security-policy': CSP('A').replace("'strict-dynamic'", '') }],
    [
      'frame-ancestors',
      { 'content-security-policy': CSP('A').replace("ancestors 'none'", "ancestors 'self'") },
    ],
    ['hsts', { 'strict-transport-security': 'max-age=300; includeSubDomains' }],
    ['hsts', { 'strict-transport-security': 'max-age=63072000' }],
    ['nosniff', { 'x-content-type-options': 'none' }],
    ['cross-origin', { 'cross-origin-resource-policy': 'cross-origin' }],
    ['referrer', { 'referrer-policy': 'unsafe-url' }],
    ['referrer', { 'referrer-policy': 'no-referrer-when-downgrade' }],
    ['referrer', { 'referrer-policy': 'strict-origin-when-cross-origin, unsafe-url' }],
    ['permissions', { 'permissions-policy': 'camera=*, geolocation=()' }],
    ['permissions', { 'permissions-policy': 'geolocation=(), payment=()' }],
  ])('%s is weak for a weakened value', (id, override) => {
    expect(verdicts({ ...first, ...override }, second)[id]).toBe('weak');
  });

  test('a referrer policy list counts the last policy the browser knows', () => {
    const policy = (value) => verdicts({ ...first, 'referrer-policy': value }, second).referrer;
    expect(policy('unsafe-url, strict-origin-when-cross-origin')).toBe('ok');
    expect(policy('no-referrer, a-future-policy')).toBe('ok');
  });

  test('repeated or absent nonces are weak', () => {
    expect(verdicts(site('SAME', 119), site('SAME', 118))['csp-nonce']).toBe('weak');
    const bare = { ...first, 'content-security-policy': "default-src 'none'; script-src 'self'" };
    expect(verdicts(bare, second)['csp-nonce']).toBe('weak');
  });

  test('rate limit is ok once the request is counted, even when another isolate answers second', () => {
    expect(verdicts(site('AAAA', 119), site('BBBB', 119))['rate-limit']).toBe('ok');
    expect(verdicts(site('AAAA', 120), site('BBBB', 120))['rate-limit']).toBe('weak');
    expect(verdicts(site('AAAA', 'n/a'), site('BBBB', 118))['rate-limit']).toBe('weak');
  });

  test('shows both nonces and both remaining counts', () => {
    const byId = Object.fromEntries(
      evaluate(first, second).map((check) => [check.id, check.observed])
    );
    expect(byId['csp-nonce']).toContain('AAAA');
    expect(byId['csp-nonce']).toContain('BBBB');
    expect(byId['rate-limit']).toEqual(expect.stringContaining('119'));
    expect(byId['rate-limit']).toEqual(expect.stringContaining('118'));
  });

  test('parses upper-case header names and CSP directives with extra spaces', () => {
    const spaced =
      "DEFAULT-SRC   'none' ;  script-src  'self'   'NONCE-Abc'  'Strict-Dynamic' ;;  frame-ancestors 'none'";
    const a = engine.normalizeHeaders([['Content-Security-Policy', spaced]]);
    const b = engine.normalizeHeaders([['CONTENT-SECURITY-POLICY', CSP('Zzz')]]);
    const byId = Object.fromEntries(
      engine.evaluateChecks(a, b).map((check) => [check.id, check.verdict])
    );
    expect(
      ['csp-default', 'csp-nonce', 'csp-strict-dynamic', 'frame-ancestors'].map((id) => byId[id])
    ).toEqual(['ok', 'ok', 'ok', 'ok']);
  });

  test('reads Retry-After as seconds or as a date, and rejects other text', () => {
    expect(engine.parseRetryAfter('42', 0)).toBe(42);
    expect(engine.parseRetryAfter('Thu, 01 Jan 1970 00:00:10 GMT', 0)).toBe(10);
    expect(engine.parseRetryAfter('soon', 0)).toBeNull();
  });
});

function el(tag, parent, attrs = {}) {
  const node = createFakeElement(tag);
  Object.entries(attrs).forEach(([name, value]) => node.setAttribute(name, value));
  if (parent) parent.appendChild(node);
  return node;
}

function buildPanel() {
  const panel = el('div', null, { id: 'lab-headers' });
  const root = el('div', panel, {
    'data-lab-headers': '',
    'data-state': 'idle',
    'data-label-ok': 'OK',
    'data-label-weak': 'WEAK',
    'data-label-missing': 'NONE',
    'data-msg-limited': 'wait {n}',
    'data-msg-limited-unknown': 'wait',
    'data-msg-failed-network': 'network',
    'data-msg-failed-deadline': 'deadline',
    'data-msg-failed-status': 'status {n}',
  });
  const run = el('button', root, { 'data-action': 'run', disabled: '' });
  const message = el('p', root, { 'data-message': '' });
  const results = el('div', root, { 'data-results': '' });
  const time = el('time', results, { 'data-checked-at': '' });
  const rows = IDS.map((id) => {
    const row = el('tr', results, { 'data-check': id });
    el('span', row, { 'data-observed': '' });
    el('span', row, { class: 'lab-verdict' });
    return row;
  });
  const raw = el('button', root, { 'data-action': 'raw', 'aria-expanded': 'false', disabled: '' });
  const region = el('div', root, { 'data-open': 'false' });
  const list = el('dl', region, { 'data-raw-list': '' });
  return { panel, root, run, message, results, time, rows, raw, region, list };
}

const answer = (status, headers) =>
  Promise.resolve({ status, ok: status < 300, headers: new Headers(headers) });

function stateReached(root, state) {
  if (root.getAttribute('data-state') === state) return Promise.resolve();
  return new Promise((resolve) => {
    const set = root.setAttribute.bind(root);
    root.setAttribute = (name, value) => {
      set(name, value);
      if (name === 'data-state' && value === state) resolve();
    };
  });
}

function mount(fetchFn) {
  const ui = buildPanel();
  global.document = {
    ...createFakeDocument(),
    getElementById: (id) => (id === 'lab-headers' ? ui.panel : null),
    createElement: createFakeElement,
  };
  global.location = { pathname: '/' };
  initLabHeaders({ fetchFn, now: () => Date.UTC(2026, 10, 30, 9, 0, 0) });
  return ui;
}

async function press(ui, state) {
  const reached = stateReached(ui.root, state);
  ui.run.click();
  await reached;
}

afterEach(() => {
  jest.useRealTimers();
  delete global.document;
  delete global.location;
});

describe('lab-headers binding', () => {
  test('is a no-op without the panel', () => {
    global.document = { ...createFakeDocument(), getElementById: () => null };
    expect(() => initLabHeaders()).not.toThrow();
  });

  test('idle: controls enabled, nothing observed and no request sent', () => {
    const fetchFn = jest.fn();
    const ui = mount(fetchFn);
    expect(ui.root.getAttribute('data-state')).toBe('idle');
    expect(ui.run.hasAttribute('disabled')).toBe(false);
    expect(ui.rows.some((row) => row.hasAttribute('data-verdict'))).toBe(false);
    expect(ui.root.hasAttribute('data-has-result')).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  test('a run sends two HEAD requests in sequence and fills every row', async () => {
    const fetchFn = jest.fn(() =>
      answer(200, site(`N${fetchFn.mock.calls.length}`, 120 - fetchFn.mock.calls.length))
    );
    const ui = mount(fetchFn);
    const checked = stateReached(ui.root, 'checked');
    ui.run.click();
    expect(ui.root.getAttribute('data-state')).toBe('checking');
    expect(ui.root.getAttribute('aria-busy')).toBe('true');
    await checked;
    expect(fetchFn.mock.calls.map(([path, init]) => [path, init.method, init.cache])).toEqual([
      ['/', 'HEAD', 'no-store'],
      ['/', 'HEAD', 'no-store'],
    ]);
    expect(ui.rows.map((row) => row.getAttribute('data-verdict'))).toEqual(IDS.map(() => 'ok'));
    expect(ui.time.getAttribute('datetime')).toBe('2026-11-30T09:00:00.000Z');
    expect(ui.list.children.length).toBeGreaterThan(0);
    ui.raw.click();
    expect(ui.raw.getAttribute('aria-expanded')).toBe('true');
    expect(ui.region.getAttribute('data-open')).toBe('true');
  });

  test('a press while a check is pending sends nothing more', async () => {
    const releases = [];
    let secondSent;
    const second = new Promise((resolve) => {
      secondSent = resolve;
    });
    const fetchFn = jest.fn(
      () =>
        new Promise((resolve) => {
          releases.push(resolve);
          if (releases.length === 2) secondSent();
        })
    );
    const ui = mount(fetchFn);
    ui.run.click();
    ui.run.click();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const response = { status: 200, ok: true, headers: new Headers(site('A', 119)) };
    releases[0](response);
    await second;
    ui.run.click();
    expect(fetchFn).toHaveBeenCalledTimes(2);
    const checked = stateReached(ui.root, 'checked');
    releases[1](response);
    await checked;
  });

  test('a 429 ends in limited with the Retry-After wait and no verdict', async () => {
    const ui = mount(() => answer(429, { 'retry-after': '37' }));
    await press(ui, 'limited');
    expect(ui.message.textContent).toBe('wait 37');
    expect(ui.rows.some((row) => row.hasAttribute('data-verdict'))).toBe(false);
    expect(ui.results.hasAttribute('data-stale')).toBe(false);
  });

  test('limited and failed mark the earlier result; a later success clears the message', async () => {
    let mode = 'ok';
    let sent = 0;
    const ui = mount(() => {
      if (mode === 'limit') return answer(429, { 'retry-after': '5' });
      if (mode === 'fail') return Promise.reject(new TypeError('offline'));
      sent += 1;
      return answer(200, site(`N${sent}`, 100 - sent));
    });
    await press(ui, 'checked');
    const earlier = ui.time.getAttribute('datetime');
    mode = 'limit';
    await press(ui, 'limited');
    expect(ui.results.getAttribute('data-stale')).toBe('true');
    expect(ui.time.getAttribute('datetime')).toBe(earlier);
    mode = 'fail';
    await press(ui, 'failed');
    expect(ui.message.textContent).toBe('network');
    expect(ui.results.getAttribute('data-stale')).toBe('true');
    expect(ui.rows[0].getAttribute('data-verdict')).toBe('ok');
    mode = 'ok';
    await press(ui, 'checked');
    expect(ui.message.textContent).toBe('');
    expect(ui.results.hasAttribute('data-stale')).toBe(false);
  });

  test('another status than success or 429 fails with the code', async () => {
    const ui = mount(() => answer(503, {}));
    await press(ui, 'failed');
    expect(ui.message.textContent).toBe('status 503');
  });

  test('no response within 8 seconds fails with the deadline cause', async () => {
    jest.useFakeTimers();
    const ui = mount(() => new Promise(() => {}));
    const failed = stateReached(ui.root, 'failed');
    ui.run.click();
    jest.advanceTimersByTime(8000);
    await failed;
    expect(ui.message.textContent).toBe('deadline');
    ui.run.click();
    expect(ui.root.getAttribute('data-state')).toBe('checking');
  });
});
