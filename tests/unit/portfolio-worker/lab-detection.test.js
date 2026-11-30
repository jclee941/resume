const { renderBody } = require('../../../apps/portfolio/lib/cards/lab-detection');

const MODULES = '../../../apps/portfolio/src/scripts/modules';
const LOCALES = ['ko', 'en', 'ja'];
const SOURCE_IDS = ['brute', 'spray', 'slow', 'typo', 'svc', 'nat'];

let engine;
beforeAll(async () => {
  engine = await import(`${MODULES}/lab-detection-engine.js`);
});

const outcomes = (settings) =>
  Object.fromEntries(engine.evaluate(settings).sources.map((s) => [s.id, s.outcome]));
const run = (overrides) => ({ ...engine.DEFAULT_SETTINGS, exception: false, ...overrides });
const expectOutcomes = (actual, expected) =>
  expect(actual).toEqual({
    brute: 'quiet',
    spray: 'quiet',
    slow: 'quiet',
    typo: 'quiet',
    svc: 'quiet',
    nat: 'quiet',
    ...expected,
  });

describe('rule model vectors', () => {
  test('V1 count 10 over 5 minutes catches only the brute force', () => {
    const settings = run({ mode: 'count', threshold: 10, window: 5 });
    expectOutcomes(outcomes(settings), { brute: 'detected', spray: 'missed', slow: 'missed' });
    expect(engine.evaluate(settings).summary).toEqual({
      detected: 1,
      missed: 2,
      falseAlerts: 0,
      alerts: 1,
    });
    expect(engine.evaluate({ ...settings, suppression: false }).summary.alerts).toBe(2);
  });

  test('V2 count 3 over 5 minutes also alerts on the mistyped password', () => {
    expectOutcomes(outcomes(run({ mode: 'count', threshold: 3, window: 5 })), {
      brute: 'detected',
      spray: 'detected',
      slow: 'missed',
      typo: 'false-alert',
    });
  });

  test('V3 count 10 over 60 minutes catches all attacks; the exception silences svc', () => {
    const settings = run({ mode: 'count', threshold: 10, window: 60 });
    expectOutcomes(outcomes(settings), {
      brute: 'detected',
      spray: 'detected',
      slow: 'detected',
      svc: 'false-alert',
    });
    expect(outcomes({ ...settings, exception: true }).svc).toBe('quiet');
  });

  test('V4 distinct 5 over 15 minutes catches only the spray', () => {
    expectOutcomes(outcomes(run({ mode: 'distinct', threshold: 5, window: 15 })), {
      brute: 'missed',
      spray: 'detected',
      slow: 'missed',
    });
  });

  test('V5 distinct 5 over 60 minutes alerts on the office NAT address', () => {
    expectOutcomes(outcomes(run({ mode: 'distinct', threshold: 5, window: 60 })), {
      brute: 'missed',
      spray: 'detected',
      slow: 'missed',
      nat: 'false-alert',
    });
  });
});

describe('event set and settings', () => {
  test('the fixed sources carry the stated number of events', () => {
    const failures = (id) => engine.EVENTS[id].filter((event) => !event.ok).length;
    expect(SOURCE_IDS.map(failures)).toEqual([40, 20, 10, 3, 12, 8]);
    expect(engine.EVENTS.typo.filter((event) => event.ok)).toHaveLength(1);
    expect(engine.EVENTS.nat.filter((event) => event.ok)).toHaveLength(8);
    expect(engine.SOURCES.map((source) => source.id)).toEqual(SOURCE_IDS);
  });

  test('a preset is selected only while the settings equal it', () => {
    expect(engine.presetOf(engine.DEFAULT_SETTINGS)).toBe('default');
    expect(engine.presetOf({ ...engine.DEFAULT_SETTINGS, ...engine.PRESETS.spray })).toBe('spray');
    expect(engine.presetOf({ ...engine.DEFAULT_SETTINGS, ...engine.PRESETS.wide })).toBe('wide');
    expect(engine.presetOf({ ...engine.DEFAULT_SETTINGS, threshold: 11 })).toBe('');
    expect(engine.presetOf({ ...engine.DEFAULT_SETTINGS, exception: true })).toBe('');
  });

  test('every outcome belongs to the ground truth of its source', () => {
    engine.WINDOWS.forEach((window) => {
      [2, 10, 40].forEach((threshold) => {
        engine.evaluate(run({ window, threshold })).sources.forEach((source) => {
          const allowed =
            source.truth === 'attack' ? ['detected', 'missed'] : ['false-alert', 'quiet'];
          expect(allowed).toContain(source.outcome);
        });
      });
    });
  });
});

describe('SPL text', () => {
  test('follows window, mode, threshold, exception and suppression', () => {
    const base = run({ mode: 'count', threshold: 10, window: 5, suppression: false });
    const spl = engine.buildSpl(base);
    expect(spl).toContain('span=5m');
    expect(spl).toContain('| where failures >= 10');
    expect(spl).not.toContain('svc-batch');
    expect(spl).not.toContain('alert.suppress');
    const full = engine.buildSpl({
      ...base,
      mode: 'distinct',
      threshold: 7,
      window: 60,
      exception: true,
      suppression: true,
    });
    expect(full).toContain('span=60m');
    expect(full).toContain('| where users >= 7');
    expect(full).toContain('NOT user="svc-batch"');
    expect(full.match(/^alert\.suppress/gm)).toHaveLength(3);
  });
});

describe.each(LOCALES)('renderBody(%s)', (locale) => {
  const html = renderBody(locale);
  const count = (pattern) => (html.match(pattern) || []).length;

  test('renders the fixed controls, all disabled', () => {
    expect(html).toMatch(/<input type="range"[^>]*name="threshold"[^>]*min="2" max="40" step="1"/);
    expect(count(/data-window="(1|5|15|30|60)"/g)).toBe(5);
    expect(count(/data-mode="(count|distinct)"/g)).toBe(2);
    expect(count(/data-preset="(default|spray|wide)"/g)).toBe(3);
    expect(count(/role="switch" data-toggle="(exception|suppression)"/g)).toBe(2);
    const controls = html.match(/<(button|input)\b[^>]*>/g);
    expect(controls.length).toBeGreaterThan(0);
    controls.forEach((tag) => expect(tag).toMatch(/\sdisabled(\s|>)/));
  });

  test('renders one row per source with its ground truth and the default SPL', () => {
    SOURCE_IDS.forEach((id) => expect(html).toContain(`data-source="${id}"`));
    expect(count(/data-truth="attack"/g)).toBe(3);
    expect(count(/data-truth="benign"/g)).toBe(3);
    const [, serverSpl] = html.match(/<pre class="lab-code" data-spl[^>]*>([^<]*)<\/pre>/);
    expect(
      serverSpl
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&')
    ).toBe(engine.buildSpl(engine.DEFAULT_SETTINGS));
    expect(html).toContain('class="lab-note lab-noscript"');
  });

  test('keeps the CSP and copy rules', () => {
    expect(html).not.toMatch(/\sstyle=/);
    expect(html).not.toContain('%');
    expect(html).not.toMatch(/<section\b/);
  });
});

describe('script classes', () => {
  const visible = (locale) => renderBody(locale).replace(/<[^>]*>/g, ' ');
  test('English has no CJK text and Japanese has no Hangul', () => {
    expect(visible('en')).not.toMatch(
      /[\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u
    );
    expect(visible('ja')).not.toMatch(/\p{Script=Hangul}/u);
  });
});
