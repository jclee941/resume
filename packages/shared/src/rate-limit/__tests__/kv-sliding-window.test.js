import test from 'node:test';
import assert from 'node:assert/strict';
import { checkKvSlidingWindowRateLimit as checkRateLimit } from '../kv-sliding-window.js';

class MemoryKv {
  constructor() {
    this.store = new Map();
  }

  async get(key, options = {}) {
    const value = this.store.get(key);
    if (value === undefined) {
      return null;
    }
    if (options.type === 'json') {
      return JSON.parse(value);
    }
    return value;
  }

  async put(key, value) {
    this.store.set(key, value);
  }
}

function requestFor(pathname, ip = '198.51.100.10') {
  return new Request(`https://resume.jclee.me${pathname}`, {
    headers: {
      'cf-connecting-ip': ip,
    },
  });
}

test('rate limit warns on first overflow and blocks next overflow', async () => {
  const env = { RATE_LIMIT_KV: new MemoryKv() };
  const pathname = '/api/auth/login';

  for (let i = 0; i < 10; i++) {
    const result = await checkRateLimit(requestFor(pathname), pathname, env);
    assert.equal(result.ok, true);
  }

  const firstOverflow = await checkRateLimit(requestFor(pathname), pathname, env);
  assert.equal(firstOverflow.ok, true);
  assert.equal(firstOverflow.headers['X-RateLimit-Warn'], 'true');
  assert.equal(firstOverflow.headers['X-RateLimit-Violation'], '1');

  const secondOverflow = await checkRateLimit(requestFor(pathname), pathname, env);
  assert.equal(secondOverflow.ok, false);
  assert.equal(secondOverflow.status, 429);
  assert.equal(secondOverflow.headers['X-RateLimit-Violation'], '2');
});

test('rate limit enters temporary block on third overflow', async () => {
  const env = { RATE_LIMIT_KV: new MemoryKv() };
  const pathname = '/api/auth/login';

  for (let i = 0; i < 13; i++) {
    await checkRateLimit(requestFor(pathname, '203.0.113.8'), pathname, env);
  }

  const blocked = await checkRateLimit(requestFor(pathname, '203.0.113.8'), pathname, env);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers['X-RateLimit-Blocked'], 'true');
  assert.equal(blocked.headers['X-RateLimit-Violation'], '3');
});

test('the MCP endpoint is limited as an API path, not as a dashboard page', async () => {
  const env = { RATE_LIMIT_KV: new MemoryKv() };

  const mcp = await checkRateLimit(requestFor('/mcp'), '/mcp', env);
  const page = await checkRateLimit(requestFor('/'), '/', env);

  assert.equal(mcp.headers['X-RateLimit-Limit'], '80');
  assert.equal(page.headers['X-RateLimit-Limit'], '180');
  assert.ok([...env.RATE_LIMIT_KV.store.keys()].some((key) => key.startsWith('ratelimit:v2:api:')));
});

test('reads block and window keys concurrently and schedules allowed-path writes via waitUntil', async () => {
  const inFlightGets = [];
  let resolveBlockGet;
  let resolveWindowGet;
  let resolveWindowPut;
  const scheduled = [];
  const kv = {
    get(key) {
      inFlightGets.push(key);
      if (key.endsWith(':block')) {
        return new Promise((resolve) => {
          resolveBlockGet = () => resolve(null);
        });
      }
      if (key.includes(':window:')) {
        return new Promise((resolve) => {
          resolveWindowGet = () => resolve({ count: 2 });
        });
      }
      return Promise.resolve(null);
    },
    put() {
      return new Promise((resolve) => {
        resolveWindowPut = () => resolve();
      });
    },
  };

  const resultPromise = checkRateLimit(
    requestFor('/health', '198.51.100.42'),
    '/health',
    { RATE_LIMIT_KV: kv },
    { waitUntil: (promise) => scheduled.push(promise) }
  );

  await Promise.resolve();
  assert.equal(inFlightGets.length, 2, 'blockKey and windowKey must be fetched in parallel');
  assert.ok(inFlightGets.some((k) => k.endsWith(':block')));
  assert.ok(inFlightGets.some((k) => k.includes(':window:')));

  resolveBlockGet();
  resolveWindowGet();

  // Result must resolve before the slow allowed-path kv.put settles.
  const result = await resultPromise;
  assert.equal(result.ok, true);
  assert.equal(result.headers['X-RateLimit-Remaining'], '177');
  assert.equal(scheduled.length, 1);

  resolveWindowPut();
  await Promise.all(scheduled);
});

test('overflow strike, block, and auth writes remain awaited even when waitUntil is supplied', async () => {
  const kv = new MemoryKv();
  const scheduled = [];
  const waitUntil = (promise) => scheduled.push(promise);
  const env = { RATE_LIMIT_KV: kv };
  const pathname = '/api/auth/login';
  const ip = '198.51.100.99';

  // Auth policy allowed-path writes stay awaited and are never deferred via waitUntil.
  for (let i = 0; i < 10; i++) {
    const allowed = await checkRateLimit(requestFor(pathname, ip), pathname, env, { waitUntil });
    assert.equal(allowed.ok, true);
    assert.equal(scheduled.length, 0);
  }

  let strikePutResolved = false;
  let blockPutResolved = false;
  const originalPut = kv.put.bind(kv);
  kv.put = async (key, value) => {
    await originalPut(key, value);
    if (key.endsWith(':strikes')) strikePutResolved = true;
    if (key.endsWith(':block')) blockPutResolved = true;
  };

  const overflow1 = await checkRateLimit(requestFor(pathname, ip), pathname, env, { waitUntil });
  assert.equal(overflow1.headers['X-RateLimit-Violation'], '1');
  assert.equal(strikePutResolved, true);
  assert.equal(scheduled.length, 0);

  const overflow2 = await checkRateLimit(requestFor(pathname, ip), pathname, env, { waitUntil });
  assert.equal(overflow2.ok, false);
  assert.equal(overflow2.headers['X-RateLimit-Violation'], '2');

  const overflow3 = await checkRateLimit(requestFor(pathname, ip), pathname, env, { waitUntil });
  assert.equal(overflow3.ok, false);
  assert.equal(overflow3.status, 429);
  assert.equal(overflow3.headers['X-RateLimit-Blocked'], 'true');
  assert.equal(overflow3.headers['X-RateLimit-Violation'], '3');
  assert.equal(blockPutResolved, true);
  assert.equal(scheduled.length, 0);
});

test('enforces active temporary block even when window key KV read rejects', async () => {
  const futureUntil = Math.floor(Date.now() / 1000) + 60;
  const kv = {
    async get(key) {
      if (key.endsWith(':block')) return { until: futureUntil };
      throw new Error('window read transient failure');
    },
    async put() {
      assert.fail('blocked request must not write window state');
    },
  };

  const result = await checkRateLimit(requestFor('/health', '198.51.100.77'), '/health', {
    RATE_LIMIT_KV: kv,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 429);
  assert.equal(result.headers['X-RateLimit-Blocked'], 'true');
});

test('catches background kv.put rejections cleanly when scheduled via waitUntil', async () => {
  const scheduled = [];
  const originalError = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args);
  try {
    const kv = {
      async get() {
        return null;
      },
      async put() {
        throw new Error('kv write failed');
      },
    };

    const result = await checkRateLimit(
      requestFor('/health', '198.51.100.88'),
      '/health',
      { RATE_LIMIT_KV: kv },
      { waitUntil: (promise) => scheduled.push(promise) }
    );
    assert.equal(result.ok, true);
    assert.equal(scheduled.length, 1);
    await Promise.all(scheduled);
    assert.equal(logged.length, 1);
  } finally {
    console.error = originalError;
  }
});
