import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { readPlatformSession, writePlatformSession } from '../../platform-session.js';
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
      delete: async (key) => void kv.delete(key),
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

  it('auto-completes MFA unattended via Pushbullet with zero Slack noise and falls back on timeout/retry', async () => {
    const kv = new Map();
    const env = { ...createEnv(kv), PUSHBULLET_API_KEY: 'pb-live-key' };
    const notifications = [];
    let now = 1_796_805_000_000;
    let pbPollCount = 0;

    const remFetch = async (url, init) => {
      const target = String(url);
      if (target.endsWith('/auths/login')) {
        return Response.json({
          code: 'ok',
          data: { mfa: { required: true, verification_token: 'vt-pb', expires_in: 1800 } },
        });
      }
      if (target.endsWith('/sessions/mfa/sms')) {
        return Response.json({
          code: 'ok',
          data: { certification: { masked_phone: '010-57**-**92', expires_in: 180 } },
        });
      }
      if (target.endsWith('/auths/login/mfa')) {
        const body = JSON.parse(String(init.body));
        assert.equal(body.code, '819273');
        assert.equal(body.verification_token, 'vt-pb');
        return Response.json({ code: 'ok', data: { device: { token: 'pb-session-token' } } });
      }
      throw new Error(`unexpected rem url ${target}`);
    };

    const pbFetch = async (url) => {
      const target = String(url);
      if (target.endsWith('/v2/devices')) {
        return Response.json({ devices: [{ iden: 'dev-pb', active: true, has_sms: true }] });
      }
      pbPollCount += 1;
      if (pbPollCount === 1) {
        return Response.json({ encrypted: false, threads: [] });
      }
      return Response.json({
        encrypted: false,
        threads: [
          {
            id: '1510',
            latest: {
              id: 'm-1',
              direction: 'incoming',
              timestamp: Math.floor(now / 1000) + 1,
              body: '[Web발신]\n[인증번호: 819273] 리멤버 인증번호를 입력해주세요.',
            },
          },
        ],
      });
    };

    const okRes = await refreshRememberSession(env, {
      fetchImpl: remFetch,
      pushbulletFetchImpl: pbFetch,
      pushbulletWait: {
        timeoutMs: 5_000,
        intervalMs: 1_000,
        sleep: async (ms) => {
          now += ms;
        },
      },
      clock: () => now,
      notify: async (_env, text) => notifications.push(text),
    });

    assert.equal(okRes.ok, true);
    assert.equal(okRes.mfaCompleted, true);
    assert.equal(okRes.mfaSource, 'pushbullet');
    assert.equal(notifications.length, 0);
    assert.equal(await readPlatformSession(env, 'remember'), 'pb-session-token');
    assert.equal(kv.has(REMEMBER_MFA_CHALLENGE_KEY), false);

    // Timeout leaves encrypted challenge active with baseline IDs, notifies Slack once, and retries without sending another SMS
    const kvRetry = new Map();
    const retryEnv = { ...createEnv(kvRetry), PUSHBULLET_API_KEY: 'pb-live-key' };
    const retryNotes = [];
    let smsSent = 0;
    let smsArrived = false;
    const retryRemFetch = async (url, init) => {
      const target = String(url);
      if (target.endsWith('/auths/login')) {
        return Response.json({
          code: 'ok',
          data: { mfa: { required: true, verification_token: 'vt-retry', expires_in: 1800 } },
        });
      }
      if (target.endsWith('/sessions/mfa/sms')) {
        smsSent += 1;
        return Response.json({
          code: 'ok',
          data: { certification: { masked_phone: '010-57**-**92', expires_in: 180 } },
        });
      }
      if (target.endsWith('/auths/login/mfa')) {
        const body = JSON.parse(String(init.body));
        assert.equal(body.code, '445566');
        return Response.json({ code: 'ok', data: { device: { token: 'retried-tok' } } });
      }
      throw new Error(`unexpected ${target}`);
    };
    const retryPbFetch = async (url) => {
      if (String(url).endsWith('/v2/devices')) {
        return Response.json({ devices: [{ iden: 'dev-pb', active: true, has_sms: true }] });
      }
      return Response.json({
        encrypted: false,
        threads: smsArrived
          ? [
              {
                id: '1510',
                latest: {
                  id: 'm-late',
                  direction: 'incoming',
                  timestamp: Math.floor(now / 1000) + 10,
                  body: '[Web발신]\n[인증번호: 445566] 리멤버 인증번호를 입력해주세요.',
                },
              },
            ]
          : [],
      });
    };

    const timedOutRes = await refreshRememberSession(retryEnv, {
      fetchImpl: retryRemFetch,
      pushbulletFetchImpl: retryPbFetch,
      pushbulletWait: {
        timeoutMs: 1_500,
        intervalMs: 1_000,
        sleep: async (ms) => {
          now += ms;
        },
      },
      clock: () => now,
      notify: async (_env, text) => retryNotes.push(text),
    });
    assert.equal(timedOutRes.ok, false);
    assert.equal(timedOutRes.mfaInitiated, true);
    assert.equal(timedOutRes.pushbulletFallbackReason, 'PUSHBULLET_TIMEOUT');
    assert.equal(smsSent, 1);
    assert.equal(retryNotes.length, 1);
    assert.match(retryNotes[0], /PUSHBULLET_TIMEOUT/);

    smsArrived = true;
    const completedOnRetry = await refreshRememberSession(retryEnv, {
      fetchImpl: retryRemFetch,
      pushbulletFetchImpl: retryPbFetch,
      clock: () => now + 5_000,
      notify: async (_env, text) => retryNotes.push(text),
    });
    assert.equal(completedOnRetry.ok, true);
    assert.equal(completedOnRetry.mfaCompleted, true);
    assert.equal(smsSent, 1);
    assert.equal(await readPlatformSession(retryEnv, 'remember'), 'retried-tok');
  });

  it('guards unattended withRememberToken against sending SMS when Pushbullet preflight fails', async () => {
    const kv = new Map();
    const env = { ...createEnv(kv), PUSHBULLET_API_KEY: 'pb-live-key' };
    let smsSent = 0;

    const remFetch = async (url) => {
      if (String(url).endsWith('/auths/login')) {
        return Response.json({
          code: 'ok',
          data: { mfa: { required: true, verification_token: 'vt-guard', expires_in: 1800 } },
        });
      }
      if (String(url).endsWith('/sessions/mfa/sms')) {
        smsSent += 1;
        return Response.json({ code: 'ok', data: { certification: { expires_in: 180 } } });
      }
      throw new Error(`unexpected ${url}`);
    };

    const encryptedPbFetch = async (url) => {
      if (String(url).endsWith('/v2/devices')) {
        return Response.json({ devices: [{ iden: 'dev-enc', active: true, has_sms: true }] });
      }
      return Response.json({ encrypted: true, threads: [] });
    };

    await assert.rejects(
      withRememberToken(env, async () => 'unreachable', {
        fetchImpl: remFetch,
        pushbulletFetchImpl: encryptedPbFetch,
      }),
      (err) => err.code === 'PUSHBULLET_ENCRYPTED'
    );
    assert.equal(smsSent, 0);
  });

  it('delegates immediately without waiting or double-notifying when initiated challenge hits alreadyPending race', async () => {
    const kv = new Map();
    const { encrypt } = await import('@resume/shared/crypto');
    const now = 1_796_805_000_000;
    let firstPeekDone = false;
    const baseEnv = createEnv(kv);
    const racedEnv = {
      ...baseEnv,
      PUSHBULLET_API_KEY: 'pb-race-key',
      SESSIONS: {
        get: async (key) => {
          if (key === REMEMBER_MFA_CHALLENGE_KEY && !firstPeekDone) {
            firstPeekDone = true;
            return null;
          }
          return kv.get(key) ?? null;
        },
        put: async (key, value) => void kv.set(key, value),
        delete: async (key) => void kv.delete(key),
      },
    };

    kv.set(
      REMEMBER_MFA_CHALLENGE_KEY,
      await encrypt(
        JSON.stringify({
          verificationToken: 'vt-winner',
          maskedPhone: '010-57**-**92',
          sentAt: now,
          smsExpiresAt: now + 180_000,
          tokenExpiresAt: now + 1_800_000,
          attempts: 0,
          pushbulletBaselineIds: { 'd-race': [] },
        }),
        racedEnv
      )
    );

    const notifications = [];
    const sleepCalls = [];
    const res = await refreshRememberSession(racedEnv, {
      clock: () => now + 5_000,
      notify: async (_env, text) => notifications.push(text),
      pushbulletWait: {
        timeoutMs: 60_000,
        intervalMs: 3_000,
        sleep: async (ms) => {
          sleepCalls.push(ms);
        },
      },
      pushbulletFetchImpl: async (url) => {
        if (String(url).endsWith('/v2/devices')) {
          return Response.json({ devices: [{ iden: 'd-race', active: true, has_sms: true }] });
        }
        return Response.json({
          encrypted: false,
          threads: [
            {
              id: '1510',
              latest: {
                id: 'race-msg-1',
                direction: 'incoming',
                timestamp: Math.floor(now / 1000) + 2,
                body: '[Web발신]\n[인증번호: 556677] 리멤버 인증번호를 입력해주세요.',
              },
            },
          ],
        });
      },
      fetchImpl: async (url, init) => {
        if (String(url).endsWith('/auths/login')) {
          return Response.json({
            code: 'ok',
            data: { mfa: { required: true, verification_token: 'vt-loser', expires_in: 1800 } },
          });
        }
        if (String(url).endsWith('/auths/login/mfa')) {
          const parsed = JSON.parse(String(init.body));
          assert.equal(parsed.verification_token, 'vt-winner');
          assert.equal(parsed.code, '556677');
          return Response.json({ code: 'ok', data: { device: { token: 'winner-tok' } } });
        }
        throw new Error(`unexpected ${url}`);
      },
    });

    assert.equal(res.ok, true);
    assert.equal(res.mfaCompleted, true);
    assert.equal(sleepCalls.length, 0);
    assert.equal(notifications.length, 0);
  });

  it('returns REMEMBER_MFA_NOT_CONFIGURED when SESSIONS.get is missing and avoids /auths/login when initiateMfa=false sees active challenge', async () => {
    const missingGet = await refreshRememberSession(
      /** @type {any} */ ({ SESSIONS: { put: async () => {} } })
    );
    assert.equal(missingGet.ok, false);
    assert.equal(missingGet.code, 'REMEMBER_MFA_NOT_CONFIGURED');

    const kv = new Map();
    const env = createEnv(kv);
    const { encrypt } = await import('@resume/shared/crypto');
    const now = 1_796_805_000_000;
    kv.set(
      REMEMBER_MFA_CHALLENGE_KEY,
      await encrypt(
        JSON.stringify({
          verificationToken: 'vt-active-keep',
          maskedPhone: '010-57**-**92',
          sentAt: now,
          smsExpiresAt: now + 180_000,
          tokenExpiresAt: now + 1_800_000,
          attempts: 0,
        }),
        env
      )
    );

    let loginCalls = 0;
    const bgRes = await refreshRememberSession(env, {
      initiateMfa: false,
      clock: () => now + 10_000,
      fetchImpl: async () => {
        loginCalls += 1;
        throw new Error('should not hit /auths/login');
      },
    });
    assert.equal(bgRes.ok, false);
    assert.equal(bgRes.mfaInitiated, false);
    assert.equal(bgRes.alreadyPending, true);
    assert.equal(bgRes.code, REMEMBER_MFA_REQUIRED);
    assert.equal(loginCalls, 0);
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
