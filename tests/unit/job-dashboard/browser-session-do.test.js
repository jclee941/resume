const path = require('node:path');

const root = path.join(__dirname, '../../..');
const src = path.join(root, 'apps/job-dashboard/src');

describe('BrowserSessionDO alarm resilience', () => {
  let BrowserSessionDO;
  let sessionsImpl;

  beforeAll(async () => {
    sessionsImpl = async () => [];
    jest.unstable_mockModule('@cloudflare/puppeteer', () => ({
      default: {
        sessions: (...args) => sessionsImpl(...args),
        limits: async () => ({
          activeSessions: [],
          maxConcurrentSessions: 5,
          allowedBrowserAcquisitions: 5,
        }),
        acquire: async () => ({ sessionId: 'sess-1' }),
      },
    }));
    ({ BrowserSessionDO } = await import(path.join(src, 'durable-objects/browser-session-do.js')));
  });

  test('retains active locks and reschedules alarm when puppeteer.sessions fails transiently', async () => {
    const persisted = [];
    const alarms = [];
    const stored = [['sess-live', { requestId: 'req-1', lockedAt: Date.now() }]];
    const state = {
      blockConcurrencyWhile: (fn) => fn(),
      storage: {
        get: async () => stored,
        put: async (key, value) => {
          persisted.push({ key, value });
        },
        setAlarm: async (when) => {
          alarms.push(when);
        },
        deleteAll: async () => {},
      },
    };

    sessionsImpl = async () => {
      throw new Error('upstream 503');
    };
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const instance = new BrowserSessionDO(state, { MYBROWSER: {} });
      await instance.alarm();

      expect(persisted).toHaveLength(0);
      expect(alarms).toHaveLength(1);

      const statusRes = await instance.fetch(new Request('https://browser-session/status'));
      const status = await statusRes.json();
      expect(status.locked).toEqual(['sess-live']);
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('alarm does not evict a new lock acquired while puppeteer.sessions is in flight', async () => {
    let releaseSessions;
    const sessionsPromise = new Promise((resolve) => {
      releaseSessions = resolve;
    });
    const stored = [['sess-old-dead', { requestId: 'req-old', lockedAt: 1 }]];
    let currentStored = [...stored];
    const state = {
      blockConcurrencyWhile: (fn) => fn(),
      storage: {
        get: async () => currentStored,
        put: async (_key, value) => {
          currentStored = value;
        },
        setAlarm: async () => {},
        deleteAll: async () => {},
      },
    };

    sessionsImpl = async () => sessionsPromise;
    const instance = new BrowserSessionDO(state, { MYBROWSER: {} });
    const alarmPromise = instance.alarm();

    // Concurrent acquire adds 'sess-1' while alarm's sessions() snapshot is still pending.
    const acquireRes = await instance.fetch(
      new Request('https://browser-session/acquire', {
        method: 'POST',
        body: JSON.stringify({ requestId: 'req-new', fresh: true }),
      })
    );
    expect(acquireRes.status).toBe(200);

    // Upstream snapshot predating the acquire sees neither session; only sess-old-dead is stale.
    releaseSessions([]);
    await alarmPromise;

    const statusRes = await instance.fetch(new Request('https://browser-session/status'));
    const status = await statusRes.json();
    expect(status.locked).toEqual(['sess-1']);
  });
});
