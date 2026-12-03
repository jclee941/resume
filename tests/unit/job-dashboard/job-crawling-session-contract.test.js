const assert = require('node:assert/strict');
const path = require('node:path');
// Load node:test only outside Jest: requiring it under Jest leaves a TestReporterScope handle
// open, and Jest then force-exits its worker.
const nodeTest = globalThis.test ? null : require('node:test');

const test = globalThis.test || nodeTest.test;
const beforeEach = globalThis.beforeEach || nodeTest.beforeEach;
const afterAll = globalThis.afterAll || nodeTest.after;
const originalFetch = globalThis.fetch;
const encryptionKey = btoa('0123456789abcdef0123456789abcdef');
const cookieFixture = 'fixture_cookie=plain';
const moduleRoot = '../../../apps/job-dashboard/src/workflows/job-crawling';
const crawlersPromise = import(path.join(__dirname, moduleRoot, 'platform-crawlers.js'));
const cryptoPromise = import(path.join(__dirname, '../../../packages/shared/src/crypto/index.js'));
let fetchCalls;

beforeEach(() => {
  fetchCalls = [];
  globalThis.fetch = async (url, options = {}) => {
    fetchCalls.push({ url: String(url), options });
    if (String(url).includes('linkedin.com')) {
      return {
        ok: true,
        async text() {
          return '';
        },
      };
    }
    return {
      ok: true,
      async json() {
        return { data: [] };
      },
    };
  };
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});

async function encryptedEnv(plaintext) {
  const { encrypt } = await cryptoPromise;
  const encrypted = await encrypt(plaintext, { ENCRYPTION_KEY: encryptionKey });
  return {
    ENCRYPTION_KEY: encryptionKey,
    SESSIONS: {
      async get() {
        return encrypted;
      },
    },
  };
}

test('decrypts encrypted raw cookies and applies normalized Wanted query parameters across keywords', async () => {
  const { crawlWanted } = await crawlersPromise;
  const env = await encryptedEnv(cookieFixture);

  const result = await crawlWanted(env, {
    keywords: ['  platform engineering  ', 'security'],
    location: 'Seoul',
    limit: 25,
    offset: 5,
  });

  assert.deepEqual(result, { jobs: [] });
  assert.equal(fetchCalls.length, 2);
  const request = fetchCalls[0];
  assert.equal(request.options.headers.Cookie === cookieFixture, true);
  const url = new URL(request.url);
  assert.equal(url.pathname, '/api/chaos/search/v1/position');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    country: 'kr',
    query: 'platform engineering',
    limit: '20',
    offset: '5',
    locations: 'Seoul',
    sort: 'job.latest_order',
  });
  assert.equal(new URL(fetchCalls[1].url).searchParams.get('query'), 'security');
  assert.equal(url.searchParams.has('location'), false);
});

test('decrypts an encrypted cookie wrapper with snake-case expiry', async () => {
  const { crawlWanted } = await crawlersPromise;
  const env = await encryptedEnv(
    JSON.stringify({
      cookies: cookieFixture,
      expires_at: '2999-01-01T00:00:00.000Z',
    })
  );

  const result = await crawlWanted(env, { keyword: 'security' });

  assert.deepEqual(result, { jobs: [] });
  assert.equal(fetchCalls[0].options.headers.Cookie === cookieFixture, true);
});

test('rejects corrupt and expired Wanted sessions before outbound requests', async () => {
  const { crawlWanted } = await crawlersPromise;
  const corruptEnv = {
    ENCRYPTION_KEY: encryptionKey,
    SESSIONS: {
      async get() {
        return 'corrupt-fixture';
      },
    },
  };
  const expiredEnv = await encryptedEnv(
    JSON.stringify({
      cookies: cookieFixture,
      expiresAt: '2000-01-01T00:00:00.000Z',
    })
  );

  for (const env of [corruptEnv, expiredEnv]) {
    const result = await crawlWanted(env, { keyword: 'security' });
    assert.deepEqual(result.jobs, []);
    assert.match(result.error, /authentication required.*invalid wanted session/i);
  }
  assert.equal(fetchCalls.length, 0);
});

test('refreshes missing and 401-rejected Wanted sessions in crawlWanted when credentials exist', async () => {
  const { crawlWanted } = await crawlersPromise;
  const { encrypt } = await cryptoPromise;
  const store = new Map();
  const env = {
    ENCRYPTION_KEY: encryptionKey,
    WANTED_EMAIL: 'tester@example.com',
    WANTED_PASSWORD: 'pw',
    WANTED_ONEID_CLIENT_ID: 'client',
    SESSIONS: {
      async get(key) {
        return store.get(key) ?? null;
      },
      async put(key, value) {
        store.set(key, value);
      },
    },
  };
  let tokenSeq = 0;
  const searchCookies = [];
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    fetchCalls.push({ url: target, options });
    if (target.includes('/v1/auth/token')) {
      tokenSeq += 1;
      return {
        ok: true,
        status: 200,
        async json() {
          return { token: `mint-${tokenSeq}` };
        },
      };
    }
    if (target.includes('/api/v4/user')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return { id: 1 };
        },
      };
    }
    searchCookies.push(options.headers?.Cookie);
    if (options.headers?.Cookie === 'WWW_ONEID_ACCESS_TOKEN=expired') {
      return {
        ok: false,
        status: 401,
        async json() {
          return {};
        },
      };
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return { data: [] };
      },
    };
  };

  const minted = await crawlWanted(env, { keyword: 'security' });
  assert.deepEqual({ jobs: Array.from(minted.jobs) }, { jobs: [] });

  store.set(
    'auth:wanted',
    await encrypt('WWW_ONEID_ACCESS_TOKEN=expired', { ENCRYPTION_KEY: encryptionKey })
  );
  const retried = await crawlWanted(env, { keyword: 'security' });
  assert.deepEqual({ jobs: Array.from(retried.jobs) }, { jobs: [] });
  assert.equal(tokenSeq, 2);
  assert.deepEqual(Array.from(searchCookies), [
    'WWW_ONEID_ACCESS_TOKEN=mint-1',
    'WWW_ONEID_ACCESS_TOKEN=expired',
    'WWW_ONEID_ACCESS_TOKEN=mint-2',
  ]);
});

test('normalizes string and array criteria consistently for public crawlers', async () => {
  const { crawlLinkedIn, crawlRemember } = await crawlersPromise;

  await crawlRemember({ keyword: ['  cloud security  ', 'platform'] });
  await crawlLinkedIn({ keywords: '  cloud security  ', location: 'Seoul' });

  assert.equal(fetchCalls.length, 3);
  assert.deepEqual(JSON.parse(fetchCalls[0].options.body), {
    page: 1,
    per: 50,
    search: { keywords: ['cloud security'] },
  });
  assert.deepEqual(JSON.parse(fetchCalls[1].options.body), {
    page: 1,
    per: 50,
    search: { keywords: ['platform'] },
  });
  const linkedInUrl = new URL(fetchCalls[2].url);
  assert.equal(linkedInUrl.searchParams.get('keywords'), 'cloud security');
  assert.equal(linkedInUrl.searchParams.get('location'), 'Seoul');
});

test('routes Remember crawl requests through Browser Rendering REST when configured', async () => {
  const { crawlRemember } = await crawlersPromise;
  const prevFetch = globalThis.fetch;
  const browserCalls = [];
  globalThis.fetch = async (url, options = {}) => {
    browserCalls.push({ url: String(url), options });
    const payload = JSON.parse(options.body);
    const marker = payload.waitForSelector.selector.slice(1);
    const encoded = Buffer.from(
      JSON.stringify({
        status: 200,
        body: JSON.stringify({
          data: {
            job_postings: [
              {
                id: 777,
                organization: { name: 'Example Co' },
                title: 'Security Engineer',
                location: { name: 'Seoul' },
                career_period: '5년 이상',
              },
            ],
          },
        }),
        headers: [['content-type', 'application/json']],
      })
    ).toString('base64');
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          success: true,
          result: `<html><body><div id="${marker}">${encoded}</div></body></html>`,
        };
      },
    };
  };
  try {
    const result = await crawlRemember(
      { keyword: 'security' },
      { REMEMBER_BROWSER_ACCOUNT_ID: 'acc-test', REMEMBER_BROWSER_API_TOKEN: 'tok-test' }
    );
    assert.equal(browserCalls.length, 1);
    assert.equal(
      browserCalls[0].url,
      'https://api.cloudflare.com/client/v4/accounts/acc-test/browser-rendering/content'
    );
    assert.deepEqual(
      Array.from(result.jobs, (job) => ({ ...job })),
      [
        {
          id: 'remember-777',
          company: 'Example Co',
          position: 'Security Engineer',
          url: 'https://career.rememberapp.co.kr/job/posting/777',
          location: 'Seoul',
          experience: '5년 이상',
        },
      ]
    );
  } finally {
    globalThis.fetch = prevFetch;
  }
});
