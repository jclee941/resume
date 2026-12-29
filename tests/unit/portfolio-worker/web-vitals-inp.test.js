/**
 * Source-structure contract for the Web Vitals correctness fix.
 *
 * The client used to record FID (`first-input`), which Google deprecated and
 * replaced with INP in Core Web Vitals (March 2024). The server
 * (lib/metrics/web-vitals.js) already consumes `vitals.inp` but not `fid`, so
 * the old client metric was both deprecated AND unconsumed.
 *
 * web-vitals.js is PerformanceObserver-heavy (no clean pure seam), so this is a
 * static-source assertion that the deprecated path is gone and INP is wired.
 */

const fs = require('fs');
const path = require('path');

const SRC = path.join(
  __dirname,
  '..',
  '..',
  '..',
  'apps',
  'portfolio',
  'src',
  'scripts',
  'modules',
  'web-vitals.js'
);
const src = fs.readFileSync(SRC, 'utf-8');

describe('web-vitals: INP replaces deprecated FID', () => {
  test('no deprecated FID observer remains', () => {
    expect(src).not.toMatch(/observeFID/);
    expect(src).not.toMatch(/'first-input'/);
    expect(src).not.toMatch(/webVitals\.fid/);
  });

  test('an INP observer records webVitals.inp via event-timing', () => {
    expect(src).toMatch(/observeINP/);
    expect(src).toMatch(/type:\s*'event'/);
    expect(src).toMatch(/webVitals\.inp/);
    // INP tracks the LONGEST interaction; require duration usage + a threshold.
    expect(src).toMatch(/\.duration/);
    expect(src).toMatch(/durationThreshold/);
  });

  test('initWebVitals wires observeINP, not observeFID', () => {
    const init = src.slice(src.indexOf('function initWebVitals'));
    expect(init).toMatch(/observeINP\(\)/);
    expect(init).not.toMatch(/observeFID\(\)/);
  });
});

describe('web-vitals: CLS accumulates across session windows', () => {
  test('observeCLS computes max session window across separate observer batches', async () => {
    const observers = {};
    const listeners = {};
    const sentPayloads = [];
    const orig = {
      PerformanceObserver: global.PerformanceObserver,
      window: global.window,
      document: global.document,
      navigator: global.navigator,
      performance: global.performance,
      fetch: global.fetch,
      setTimeout: global.setTimeout,
    };

    try {
      global.PerformanceObserver = class {
        constructor(cb) {
          this.cb = cb;
        }
        observe(opts) {
          observers[opts.type] = this.cb;
        }
      };
      global.window = {
        location: { hostname: 'resume.jclee.me', pathname: '/' },
        addEventListener: (event, fn) => {
          listeners[event] = fn;
        },
      };
      global.document = { visibilityState: 'visible' };
      global.navigator = { userAgent: 'jest-test' };
      global.performance = { getEntriesByType: () => [] };
      global.fetch = jest.fn(async (_url, init) => {
        sentPayloads.push(JSON.parse(init.body));
        return { ok: true };
      });
      global.setTimeout = jest.fn();

      const { pathToFileURL } = require('url');
      const { initWebVitals } = await import(`${pathToFileURL(SRC).href}?t=${Date.now()}`);
      initWebVitals();

      const emitCls = (entries) => observers['layout-shift']({ getEntries: () => entries });

      // Session 1: 0.05 + 0.04 across two batches within 1s gap = 0.09 (ignores hadRecentInput & 0)
      emitCls([
        { startTime: 100, value: 0.05, hadRecentInput: false },
        { startTime: 300, value: 0.5, hadRecentInput: true },
        { startTime: 400, value: 0, hadRecentInput: false },
      ]);
      emitCls([{ startTime: 800, value: 0.04, hadRecentInput: false }]);

      // Session 2 (>1s gap at 2000ms): chain shifts <1s apart past the 5s window cap (7100 - 2000 >= 5000)
      emitCls([
        { startTime: 2000, value: 0.01, hadRecentInput: false },
        { startTime: 2800, value: 0.01, hadRecentInput: false },
        { startTime: 3600, value: 0.01, hadRecentInput: false },
        { startTime: 4400, value: 0.01, hadRecentInput: false },
        { startTime: 5200, value: 0.01, hadRecentInput: false },
        { startTime: 6000, value: 0.01, hadRecentInput: false },
        { startTime: 6800, value: 0.01, hadRecentInput: false },
      ]);
      // Session 3 (gap 300ms < 1000ms, but 7100 - 2000 = 5100ms >= 5000ms -> resets window!): 0.06 + 0.06 = 0.12
      emitCls([
        { startTime: 7100, value: 0.06, hadRecentInput: false },
        { startTime: 7500, value: 0.06, hadRecentInput: false },
      ]);

      listeners.pagehide();
      expect(sentPayloads).toHaveLength(1);
      expect(sentPayloads[0].cls).toBe(0.12);
    } finally {
      Object.assign(global, orig);
    }
  });
});

describe('web-vitals: no redundant visibilitychange send', () => {
  test('the once-only visibilitychange listener is removed', () => {
    expect(src).not.toMatch(
      /addEventListener\(\s*'visibilitychange',\s*sendVitals,\s*\{\s*once:\s*true\s*\}\s*\)/
    );
    // The hidden-only listener + pagehide must still cover the send paths.
    expect(src).toMatch(/visibilityState === 'hidden'/);
    expect(src).toMatch(/addEventListener\('pagehide', sendVitals\)/);
  });
});
