import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';

import { decrypt } from '@resume/shared/crypto';

import {
  mintWantedSession,
  refreshWantedSession,
  hasWantedCredentials,
  withWantedSession,
  AUTH_WANTED_KEY,
  WANTED_PROFILE_URL,
  WANTED_TOKEN_URL,
  WANTED_SESSION_TTL_S,
} from '../mint-session.js';
import { encrypt } from '@resume/shared/crypto';

const ENCRYPTION_KEY = btoa('0123456789abcdef0123456789abcdef');

const CREDS = {
  WANTED_EMAIL: 'someone@example.com',
  WANTED_PASSWORD: 'super-secret',
  WANTED_ONEID_CLIENT_ID: 'client-123',
};

function okResponse(token) {
  return {
    ok: true,
    async json() {
      return { token };
    },
  };
}

function profileResponse() {
  return {
    ok: true,
    status: 200,
    async json() {
      return { id: 'wanted-user' };
    },
  };
}

describe('mintWantedSession', () => {
  it('POSTs to the OneID token endpoint and returns the OneID cookie', async () => {
    let requestUrl = null;
    let requestOptions = null;
    const fetchImpl = mock.fn(async (url, options) => {
      requestUrl = url;
      requestOptions = options;
      return okResponse('abc123');
    });

    const cookie = await mintWantedSession(CREDS, { fetchImpl });

    assert.equal(requestUrl, WANTED_TOKEN_URL);
    assert.equal(requestOptions.method, 'POST');
    assert.equal(requestOptions.headers['oneid-agent'], 'web');

    const body = JSON.parse(requestOptions.body);
    assert.equal(body.grant_type, 'password');
    assert.equal(body.email, CREDS.WANTED_EMAIL);
    assert.equal(body.password, CREDS.WANTED_PASSWORD);
    assert.equal(body.client_id, CREDS.WANTED_ONEID_CLIENT_ID);

    assert.equal(cookie, 'WWW_ONEID_ACCESS_TOKEN=abc123');
  });

  it('throws when WANTED_ONEID_CLIENT_ID is missing', async () => {
    const fetchImpl = mock.fn(async () => okResponse('abc123'));
    await assert.rejects(
      () =>
        mintWantedSession(
          { WANTED_EMAIL: CREDS.WANTED_EMAIL, WANTED_PASSWORD: CREDS.WANTED_PASSWORD },
          { fetchImpl }
        ),
      /WANTED_ONEID_CLIENT_ID/
    );
    assert.equal(fetchImpl.mock.callCount(), 0);
  });

  it('throws when WANTED_EMAIL is missing', async () => {
    const fetchImpl = mock.fn(async () => okResponse('abc123'));
    await assert.rejects(
      () =>
        mintWantedSession(
          {
            WANTED_PASSWORD: CREDS.WANTED_PASSWORD,
            WANTED_ONEID_CLIENT_ID: CREDS.WANTED_ONEID_CLIENT_ID,
          },
          { fetchImpl }
        ),
      /WANTED_EMAIL/
    );
    assert.equal(fetchImpl.mock.callCount(), 0);
  });

  it('throws when WANTED_PASSWORD is missing', async () => {
    const fetchImpl = mock.fn(async () => okResponse('abc123'));
    await assert.rejects(
      () =>
        mintWantedSession(
          {
            WANTED_EMAIL: CREDS.WANTED_EMAIL,
            WANTED_ONEID_CLIENT_ID: CREDS.WANTED_ONEID_CLIENT_ID,
          },
          { fetchImpl }
        ),
      /WANTED_PASSWORD/
    );
    assert.equal(fetchImpl.mock.callCount(), 0);
  });

  it('throws when the OneID response is not ok', async () => {
    const fetchImpl = mock.fn(async () => ({
      ok: false,
      status: 401,
      async text() {
        return 'invalid credentials';
      },
    }));

    await assert.rejects(
      () => mintWantedSession(CREDS, { fetchImpl }),
      /OneID token request failed \(401\)/
    );
  });

  it('throws when the OneID response has no usable token', async () => {
    const fetchImpl = mock.fn(async () => okResponse(''));
    await assert.rejects(
      () => mintWantedSession(CREDS, { fetchImpl }),
      /did not include a usable token/
    );
  });
});

describe('refreshWantedSession', () => {
  it('mints a session and stores it in KV with the expected TTL', async () => {
    const fetchImpl = mock.fn(async (url) =>
      url === WANTED_TOKEN_URL ? okResponse('fresh-token') : profileResponse()
    );
    const putCalls = [];
    const env = {
      ...CREDS,
      ENCRYPTION_KEY,
      SESSIONS: {
        put: mock.fn(async (key, value, opts) => {
          putCalls.push({ key, value, opts });
        }),
      },
    };

    const result = await refreshWantedSession(env, { fetchImpl });

    assert.deepEqual(result, {
      ok: true,
      key: AUTH_WANTED_KEY,
      length: 'WWW_ONEID_ACCESS_TOKEN=fresh-token'.length,
    });
    assert.equal(env.SESSIONS.put.mock.callCount(), 1);
    assert.equal(fetchImpl.mock.callCount(), 2);
    assert.equal(fetchImpl.mock.calls[1].arguments[0], WANTED_PROFILE_URL);
    assert.equal(putCalls[0].key, AUTH_WANTED_KEY);
    assert.doesNotMatch(putCalls[0].value, /WWW_ONEID_ACCESS_TOKEN/);
    assert.equal(
      await decrypt(putCalls[0].value, { ENCRYPTION_KEY }),
      'WWW_ONEID_ACCESS_TOKEN=fresh-token'
    );
    assert.equal(putCalls[0].opts.expirationTtl, WANTED_SESSION_TTL_S);
    assert.match(putCalls[0].opts.metadata.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
  });

  it('does not store a token rejected by the Wanted profile API', async () => {
    const fetchImpl = mock.fn(async (url) => {
      if (url === WANTED_TOKEN_URL) return okResponse('rejected-token');
      return { ok: false, status: 401, json: async () => ({}) };
    });
    const env = {
      ...CREDS,
      SESSIONS: { put: mock.fn(async () => {}) },
    };

    const result = await refreshWantedSession(env, { fetchImpl });

    assert.equal(result.ok, false);
    assert.match(result.error, /profile validation failed.*401/i);
    assert.equal(env.SESSIONS.put.mock.callCount(), 0);
  });

  it('returns ok:false and never throws when creds are missing', async () => {
    const env = {
      SESSIONS: { put: mock.fn(async () => {}) },
    };

    const result = await refreshWantedSession(env);

    assert.equal(result.ok, false);
    assert.match(result.error, /WANTED_EMAIL/);
    assert.equal(env.SESSIONS.put.mock.callCount(), 0);
  });

  it('returns ok:false and never throws when the fetch fails', async () => {
    const fetchImpl = mock.fn(async () => {
      throw new Error('network down');
    });
    const env = {
      ...CREDS,
      SESSIONS: { put: mock.fn(async () => {}) },
    };

    const result = await refreshWantedSession(env, { fetchImpl });

    assert.deepEqual(result, { ok: false, error: 'network down' });
    assert.equal(env.SESSIONS.put.mock.callCount(), 0);
  });
});

describe('withWantedSession', () => {
  it('detects whether OneID credentials and KV put are configured', () => {
    assert.equal(hasWantedCredentials({ ...CREDS, SESSIONS: { put: async () => {} } }), true);
    assert.equal(hasWantedCredentials({ ...CREDS, SESSIONS: {} }), false);
    assert.equal(
      hasWantedCredentials({ WANTED_EMAIL: CREDS.WANTED_EMAIL, SESSIONS: { put: async () => {} } }),
      false
    );
  });

  it('mints when KV has none and refreshes once on rejection', async () => {
    const store = new Map();
    const env = {
      ...CREDS,
      ENCRYPTION_KEY,
      SESSIONS: {
        get: async (key) => store.get(key) ?? null,
        put: async (key, value) => void store.set(key, value),
      },
    };
    let mints = 0;
    const refresh = async (targetEnv) => {
      mints += 1;
      await targetEnv.SESSIONS.put(
        AUTH_WANTED_KEY,
        await encrypt(`WWW_ONEID_ACCESS_TOKEN=tok-${mints}`, { ENCRYPTION_KEY })
      );
      return { ok: true, key: AUTH_WANTED_KEY, length: 28 };
    };

    const first = await withWantedSession(env, async (cookie) => cookie, { refresh });
    assert.equal(first, 'WWW_ONEID_ACCESS_TOKEN=tok-1');
    assert.equal(mints, 1);

    let attempts = 0;
    const retried = await withWantedSession(
      env,
      async (cookie) => {
        attempts += 1;
        if (attempts === 1) throw new Error('rejected');
        return cookie;
      },
      { isRejected: (err) => err instanceof Error && err.message === 'rejected', refresh }
    );
    assert.equal(retried, 'WWW_ONEID_ACCESS_TOKEN=tok-2');
    assert.equal(mints, 2);
  });

  it('calls onMissing and avoids refreshing without credentials', async () => {
    const env = { ENCRYPTION_KEY, SESSIONS: { get: async () => null } };
    assert.equal(
      await withWantedSession(env, async () => 'never', { onMissing: () => 'missing' }),
      'missing'
    );

    const stored = await encrypt('WWW_ONEID_ACCESS_TOKEN=old', { ENCRYPTION_KEY });
    await assert.rejects(
      withWantedSession(
        { ENCRYPTION_KEY, SESSIONS: { get: async () => stored } },
        async () => {
          throw new Error('rejected');
        },
        { isRejected: () => true }
      ),
      /rejected/
    );
  });
});
