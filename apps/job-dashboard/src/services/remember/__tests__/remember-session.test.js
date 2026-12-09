import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { writePlatformSession } from '../../platform-session.js';
import { RememberApiError } from '../remember-api.js';
import {
  REMEMBER_MFA_CHALLENGE_KEY,
  REMEMBER_MFA_REQUIRED,
  RememberMfaRequiredError,
} from '../remember-mfa.js';
import {
  mintRememberToken,
  refreshRememberSession,
  withRememberToken,
} from '../remember-session.js';

const ENCRYPTION_KEY = btoa('0123456789abcdef0123456789abcdef');

function createEnv(kv = new Map()) {
  return {
    REMEMBER_EMAIL: 'me@example.com',
    REMEMBER_PASSWORD: 'secret',
    REMEMBER_DEVICE_ID: 'device-1',
    ENCRYPTION_KEY,
    SESSIONS: {
      get: async (key) => kv.get(key) ?? null,
      put: async (key, value) => void kv.set(key, value),
    },
  };
}

function createLoginFetch({ code = 'ok', calls = [] } = {}) {
  return async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith('/auths/login')) {
      return new Response(
        JSON.stringify({
          code,
          message: code === 'ok' ? null : 'bad',
          data: { device: { token: 'token-from-login' } },
        }),
        { status: 200, headers: [['content-type', 'application/json']] }
      );
    }
    throw new Error(`unexpected request ${url}`);
  };
}

describe('mintRememberToken', () => {
  it('logs in with the device cookie and reads the token from the body', async () => {
    const calls = [];

    const token = await mintRememberToken(createEnv(), { fetchImpl: createLoginFetch({ calls }) });

    assert.equal(token, 'token-from-login');
    assert.equal(calls[0].init.headers.Cookie, '_remember_device_id=device-1');
    assert.deepEqual(JSON.parse(calls[0].init.body), {
      email: 'me@example.com',
      password: 'secret',
    });
    assert.equal(calls.length, 1);
  });

  it('reports the login error code', async () => {
    const calls = [];

    await assert.rejects(
      mintRememberToken(createEnv(), {
        fetchImpl: createLoginFetch({ code: 'invalid_params', calls }),
      }),
      /invalid_params/
    );
    assert.equal(calls.length, 1);
  });

  it('throws RememberMfaRequiredError when Remember login requires SMS MFA', async () => {
    await assert.rejects(
      mintRememberToken(createEnv(), {
        fetchImpl: async () =>
          Response.json({
            code: 'ok',
            data: {
              user: null,
              device: null,
              mfa: { required: true, verification_token: 'vt-123', expires_in: 1800 },
            },
          }),
      }),
      (err) => err instanceof RememberMfaRequiredError && err.code === REMEMBER_MFA_REQUIRED
    );
  });
});

describe('refreshRememberSession & withRememberToken', () => {
  it('reuses active pending challenge before logging in, enforces daily limit, surfaces SMS failure, and skips unsolicited SMS in background', async () => {
    const kv = new Map();
    const env = createEnv(kv);
    const notifications = [];
    const urls = [];
    const now = 1_796_800_000_000;

    const mfaFetch = async (url) => {
      urls.push(String(url));
      if (String(url).endsWith('/auths/login')) {
        return Response.json({
          code: 'ok',
          data: {
            user: null,
            device: null,
            mfa: { required: true, verification_token: 'vt-refresh', expires_in: 1800 },
          },
        });
      }
      if (String(url).endsWith('/sessions/mfa/sms')) {
        return Response.json({
          code: 'ok',
          data: { certification: { masked_phone: '010-57**-**92', expires_in: 180 } },
        });
      }
      throw new Error(`unexpected ${url}`);
    };

    const refreshed = await refreshRememberSession(env, {
      fetchImpl: mfaFetch,
      clock: () => now,
      notify: async (_env, text) => notifications.push(text),
    });

    assert.equal(refreshed.ok, false);
    assert.equal(refreshed.mfaRequired, true);
    assert.equal(refreshed.mfaInitiated, true);
    assert.equal(refreshed.code, REMEMBER_MFA_REQUIRED);
    assert.equal(refreshed.maskedPhone, '010-57**-**92');
    assert.ok(kv.has(REMEMBER_MFA_CHALLENGE_KEY));
    assert.equal(notifications.length, 1);

    // Second refresh reuses active challenge before hitting /auths/login
    const loginCountBeforeReuse = urls.length;
    const reused = await refreshRememberSession(env, {
      fetchImpl: mfaFetch,
      clock: () => now + 60_000,
      notify: async (_env, text) => notifications.push(text),
    });
    assert.equal(reused.alreadyPending, true);
    assert.equal(reused.mfaInitiated, true);
    assert.equal(urls.length, loginCountBeforeReuse);

    // Background withRememberToken defaults to initiateMfa: false (0 SMS calls)
    const smsCountBeforeBg = urls.filter((u) => u.endsWith('/sessions/mfa/sms')).length;
    await assert.rejects(
      withRememberToken(env, async () => 'unreachable', { fetchImpl: mfaFetch }),
      (err) => err.code === REMEMBER_MFA_REQUIRED
    );
    assert.equal(urls.filter((u) => u.endsWith('/sessions/mfa/sms')).length, smsCountBeforeBg);
    assert.equal(notifications.length, 1);

    // Expired challenge -> SMS failure maps to REMEMBER_MFA_SEND_FAILED with mfaInitiated: false
    kv.delete(REMEMBER_MFA_CHALLENGE_KEY);
    const smsFail = await refreshRememberSession(env, {
      clock: () => now + 300_000,
      fetchImpl: async (url) => {
        if (String(url).endsWith('/auths/login')) {
          return Response.json({
            code: 'ok',
            data: { mfa: { required: true, verification_token: 'vt-fail', expires_in: 1800 } },
          });
        }
        return Response.json({ code: 'upstream_down' }, { status: 502 });
      },
    });
    assert.equal(smsFail.mfaInitiated, false);
    assert.equal(smsFail.code, 'REMEMBER_MFA_SEND_FAILED');

    // Limit reached maps to REMEMBER_MFA_SEND_LIMIT with mfaInitiated: false
    const dayKey = `remember:mfa:sends:${new Date(now).toISOString().slice(0, 10)}`;
    kv.set(dayKey, '4');
    const limited = await refreshRememberSession(env, {
      clock: () => now + 310_000,
      fetchImpl: mfaFetch,
    });
    assert.equal(limited.mfaInitiated, false);
    assert.equal(limited.limitReached, true);
    assert.equal(limited.code, 'REMEMBER_MFA_SEND_LIMIT');
  });
});

describe('withRememberToken', () => {
  it('logs in again when Remember rejects the stored token with 401', async () => {
    const env = createEnv();
    await writePlatformSession(env, 'remember', 'stale-token', 60);
    const seen = [];

    const result = await withRememberToken(
      env,
      async (token) => {
        seen.push(token);
        if (token === 'stale-token') throw new RememberApiError('expired', 401, null);
        return 'done';
      },
      { fetchImpl: createLoginFetch() }
    );

    assert.equal(result, 'done');
    assert.deepEqual(seen, ['stale-token', 'token-from-login']);
  });

  it('logs in again when the stored token returns 200 require_authorize', async () => {
    const env = createEnv();
    await writePlatformSession(env, 'remember', 'stale-token', 60);
    const seen = [];

    const result = await withRememberToken(
      env,
      async (token) => {
        seen.push(token);
        if (token === 'stale-token') {
          throw new RememberApiError('expired', 200, { code: 'require_authorize' });
        }
        return 'done';
      },
      { fetchImpl: createLoginFetch() }
    );

    assert.equal(result, 'done');
    assert.deepEqual(seen, ['stale-token', 'token-from-login']);
  });
});
