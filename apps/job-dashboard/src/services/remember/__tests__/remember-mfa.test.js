import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { readPlatformSession } from '../../platform-session.js';
import {
  MAX_REMEMBER_MFA_SENDS_PER_DAY,
  MAX_REMEMBER_MFA_VERIFY_ATTEMPTS,
  REMEMBER_MFA_CHALLENGE_KEY,
  completeRememberMfa,
  initiateRememberMfa,
  notifyRememberMfaChallenge,
  peekActiveRememberMfaChallenge,
  tryCompletePendingChallengeWithPushbullet,
} from '../remember-mfa.js';

const ENCRYPTION_KEY = btoa('0123456789abcdef0123456789abcdef');

function createEnv() {
  const kv = new Map();
  const notifications = [];
  return {
    kv,
    notifications,
    env: {
      REMEMBER_DEVICE_ID: 'device-1',
      ENCRYPTION_KEY,
      SESSIONS: {
        get: async (key) => kv.get(key) ?? null,
        put: async (key, value) => void kv.set(key, value),
        delete: async (key) => void kv.delete(key),
      },
    },
    notify: async (_env, text) => {
      notifications.push(text);
      return { sent: true };
    },
  };
}

describe('Remember MFA automation', () => {
  it('sends one SMS challenge, persists encrypted KV state outside auth:, and notifies Slack', async () => {
    const { env, kv, notifications, notify } = createEnv();
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url: String(url), init });
      return Response.json({
        code: 'ok',
        message: '인증번호를 발송했습니다',
        data: {
          certification: {
            masked_phone: '010-57**-**92',
            expires_in: 180,
            sent_at: '2026-12-09T17:30:03.000+09:00',
          },
        },
      });
    };

    const now = 1_796_800_000_000;
    const initiated = await initiateRememberMfa(
      env,
      { required: true, verification_token: 'vt-secret-token', expires_in: 1800 },
      { fetchImpl, clock: () => now, notify }
    );

    assert.equal(initiated.sent, true);
    assert.equal(initiated.alreadyPending, false);
    assert.equal(initiated.maskedPhone, '010-57**-**92');
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/v2\/sessions\/mfa\/sms$/);
    assert.ok(kv.has(REMEMBER_MFA_CHALLENGE_KEY));
    assert.ok(!kv.get(REMEMBER_MFA_CHALLENGE_KEY).includes('vt-secret-token'));
    assert.equal(notifications.length, 1);
    assert.match(notifications[0], /\/mfa/);
    assert.ok(!notifications[0].includes('vt-secret-token'));

    const active = await peekActiveRememberMfaChallenge(env, { clock: () => now + 1000 });
    assert.ok(active);
    assert.equal(active.maskedPhone, '010-57**-**92');
    assert.equal('verificationToken' in active, false);
  });

  it('reuses an unexpired pending challenge without sending duplicate SMS', async () => {
    const { env, notifications, notify } = createEnv();
    let smsRequests = 0;
    const fetchImpl = async () => {
      smsRequests += 1;
      return Response.json({
        code: 'ok',
        data: { certification: { masked_phone: '010-57**-**92', expires_in: 180 } },
      });
    };

    const now = 1_796_800_000_000;
    await initiateRememberMfa(
      env,
      { required: true, verification_token: 'vt-1', expires_in: 1800 },
      { fetchImpl, clock: () => now, notify }
    );
    const second = await initiateRememberMfa(
      env,
      { required: true, verification_token: 'vt-2', expires_in: 1800 },
      { fetchImpl, clock: () => now + 60_000, notify }
    );

    assert.equal(smsRequests, 1);
    assert.equal(notifications.length, 1);
    assert.equal(second.sent, false);
    assert.equal(second.alreadyPending, true);
  });

  it('enforces the daily SMS send limit', async () => {
    const { env, notify } = createEnv();
    let now = 1_796_800_000_000;
    const fetchImpl = async () =>
      Response.json({
        code: 'ok',
        data: { certification: { masked_phone: '010-57**-**92', expires_in: 180 } },
      });

    for (let i = 0; i < MAX_REMEMBER_MFA_SENDS_PER_DAY; i += 1) {
      now += 240_000;
      const res = await initiateRememberMfa(
        env,
        { required: true, verification_token: `vt-${i}`, expires_in: 1800 },
        { fetchImpl, clock: () => now, notify }
      );
      assert.equal(res.sent, true);
    }

    now += 240_000;
    const blocked = await initiateRememberMfa(
      env,
      { required: true, verification_token: 'vt-over', expires_in: 1800 },
      { fetchImpl, clock: () => now, notify }
    );
    assert.equal(blocked.sent, false);
    assert.equal(blocked.limitReached, true);
  });

  it('completes MFA verification, persists auth:remember, and clears pending challenge', async () => {
    const { env, kv, notify } = createEnv();
    const now = 1_796_800_000_000;
    await initiateRememberMfa(
      env,
      { required: true, verification_token: 'vt-live', expires_in: 1800 },
      {
        fetchImpl: async () =>
          Response.json({
            code: 'ok',
            data: { certification: { masked_phone: '010-57**-**92', expires_in: 180 } },
          }),
        clock: () => now,
        notify,
      }
    );

    const verifyCalls = [];
    const result = await completeRememberMfa(env, '123456', {
      clock: () => now + 10_000,
      fetchImpl: async (url, init) => {
        verifyCalls.push({ url: String(url), init });
        return Response.json({
          code: 'ok',
          data: { device: { token: 'minted-remember-session-token' } },
        });
      },
    });

    assert.equal(result.ok, true);
    assert.equal(verifyCalls.length, 1);
    assert.match(verifyCalls[0].url, /\/auths\/login\/mfa$/);
    assert.equal(verifyCalls[0].init.headers.Cookie, '_remember_device_id=device-1');
    assert.deepEqual(JSON.parse(verifyCalls[0].init.body), {
      verification_token: 'vt-live',
      code: '123456',
    });
    assert.equal(await readPlatformSession(env, 'remember'), 'minted-remember-session-token');
    assert.equal(kv.has(REMEMBER_MFA_CHALLENGE_KEY), false);
  });

  it('preserves pending challenge on wrong OTP without echoing code, and deletes dead tokens', async () => {
    const { env, kv, notify } = createEnv();
    const now = 1_796_800_000_000;
    await initiateRememberMfa(
      env,
      { required: true, verification_token: 'vt-retry', expires_in: 1800 },
      {
        fetchImpl: async () =>
          Response.json({
            code: 'ok',
            data: { certification: { masked_phone: '010-57**-**92', expires_in: 180 } },
          }),
        clock: () => now,
        notify,
      }
    );

    const invalidInput = await completeRememberMfa(env, 'bad-99');
    assert.equal(invalidInput.ok, false);
    assert.equal(invalidInput.code, 'REMEMBER_MFA_INVALID_CODE');
    assert.ok(!invalidInput.error.includes('bad-99'));

    const wrongCode = await completeRememberMfa(env, '654321', {
      clock: () => now + 5000,
      fetchImpl: async () =>
        Response.json(
          { code: 'invalid_certification', message: '인증번호를 확인하세요' },
          { status: 422 }
        ),
    });
    assert.equal(wrongCode.ok, false);
    assert.equal(wrongCode.code, 'invalid_certification');
    assert.ok(!wrongCode.error.includes('654321'));
    assert.equal(kv.has(REMEMBER_MFA_CHALLENGE_KEY), true);

    const deadToken = await completeRememberMfa(env, '654321', {
      clock: () => now + 6000,
      fetchImpl: async () =>
        Response.json({ code: 'mfa_token_invalid', message: '만료됨' }, { status: 401 }),
    });
    assert.equal(deadToken.ok, false);
    assert.equal(deadToken.code, 'mfa_token_invalid');
    assert.equal(kv.has(REMEMBER_MFA_CHALLENGE_KEY), false);
  });

  it('rejects cleanly when no challenge exists or when the challenge has expired', async () => {
    const { env, notify } = createEnv();
    const missing = await completeRememberMfa(env, '123456');
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'REMEMBER_MFA_NO_CHALLENGE');

    const now = 1_796_800_000_000;
    await initiateRememberMfa(
      env,
      { required: true, verification_token: 'vt-exp', expires_in: 60 },
      {
        fetchImpl: async () =>
          Response.json({
            code: 'ok',
            data: { certification: { masked_phone: '010-57**-**92', expires_in: 60 } },
          }),
        clock: () => now,
        notify,
      }
    );

    const expired = await completeRememberMfa(env, '123456', {
      clock: () => now + 120_000,
    });
    assert.equal(expired.ok, false);
    assert.equal(expired.code, 'REMEMBER_MFA_EXPIRED');
  });

  it('locks and deletes challenge after MAX_REMEMBER_MFA_VERIFY_ATTEMPTS failed checks', async () => {
    const { env, kv, notify } = createEnv();
    const now = 1_796_800_000_000;
    await initiateRememberMfa(
      env,
      { required: true, verification_token: 'vt-attempts', expires_in: 1800 },
      {
        fetchImpl: async () =>
          Response.json({
            code: 'ok',
            data: { certification: { masked_phone: '010-57**-**92', expires_in: 180 } },
          }),
        clock: () => now,
        notify,
      }
    );

    const wrongFetch = async () =>
      Response.json({ code: 'invalid_certification', message: 'mismatch' }, { status: 422 });

    for (let i = 1; i < MAX_REMEMBER_MFA_VERIFY_ATTEMPTS; i += 1) {
      const attempt = await completeRememberMfa(env, '111111', {
        clock: () => now + i * 1000,
        fetchImpl: wrongFetch,
      });
      assert.equal(attempt.ok, false);
      assert.equal(attempt.code, 'invalid_certification');
      assert.equal(kv.has(REMEMBER_MFA_CHALLENGE_KEY), true);
    }

    const capped = await completeRememberMfa(env, '111111', {
      clock: () => now + MAX_REMEMBER_MFA_VERIFY_ATTEMPTS * 1000,
      fetchImpl: wrongFetch,
    });
    assert.equal(capped.ok, false);
    assert.equal(capped.code, 'REMEMBER_MFA_MAX_ATTEMPTS');
    assert.equal(kv.has(REMEMBER_MFA_CHALLENGE_KEY), false);
  });

  it('cleans up corrupt KV challenge ciphertext, propagates SMS failure cleanly, and still succeeds if post-save delete throws', async () => {
    const { env, kv, notify } = createEnv();
    kv.set(REMEMBER_MFA_CHALLENGE_KEY, 'not-valid-ciphertext');
    assert.equal(await peekActiveRememberMfaChallenge(env), null);
    assert.equal(kv.has(REMEMBER_MFA_CHALLENGE_KEY), false);

    await assert.rejects(
      initiateRememberMfa(
        env,
        { required: true, verification_token: 'vt-sms-err', expires_in: 1800 },
        {
          fetchImpl: async () =>
            Response.json({ code: 'rate_limit', message: 'too fast' }, { status: 429 }),
          notify,
        }
      ),
      /Remember MFA SMS request failed \(429 rate_limit\)/
    );
    assert.equal(kv.has(REMEMBER_MFA_CHALLENGE_KEY), false);

    const now = 1_796_800_000_000;
    await initiateRememberMfa(
      env,
      { required: true, verification_token: 'vt-del-err', expires_in: 1800 },
      {
        fetchImpl: async () =>
          Response.json({
            code: 'ok',
            data: { certification: { masked_phone: '010-57**-**92', expires_in: 180 } },
          }),
        clock: () => now,
        notify,
      }
    );

    env.SESSIONS.delete = async () => {
      throw new Error('kv delete failed');
    };
    const okResult = await completeRememberMfa(env, '222333', {
      clock: () => now + 5000,
      fetchImpl: async () =>
        Response.json({ code: 'ok', data: { device: { token: 'saved-tok' } } }),
    });
    assert.equal(okResult.ok, true);
    assert.equal(await readPlatformSession(env, 'remember'), 'saved-tok');
  });

  it('does not count transient upstream 5xx responses toward verification attempt cap', async () => {
    const { env, kv, notify } = createEnv();
    const now = 1_796_800_000_000;
    await initiateRememberMfa(
      env,
      { required: true, verification_token: 'vt-5xx', expires_in: 1800 },
      {
        fetchImpl: async () =>
          Response.json({
            code: 'ok',
            data: { certification: { masked_phone: '010-57**-**92', expires_in: 180 } },
          }),
        clock: () => now,
        notify,
      }
    );

    const transient = await completeRememberMfa(env, '111111', {
      clock: () => now + 1000,
      fetchImpl: async () =>
        Response.json({ code: 'upstream_err', message: 'busy\nline2' }, { status: 500 }),
    });
    assert.equal(transient.ok, false);
    assert.equal(transient.upstreamStatus, 500);
    assert.ok(!transient.error.includes('\n'));
    assert.equal(kv.has(REMEMBER_MFA_CHALLENGE_KEY), true);

    const wrongFetch = async () =>
      Response.json({ code: 'invalid_certification', message: 'mismatch' }, { status: 422 });
    for (let i = 1; i < MAX_REMEMBER_MFA_VERIFY_ATTEMPTS; i += 1) {
      const attempt = await completeRememberMfa(env, '111111', {
        clock: () => now + (i + 1) * 1000,
        fetchImpl: wrongFetch,
      });
      assert.equal(attempt.ok, false);
      assert.equal(attempt.code, 'invalid_certification');
      assert.equal(attempt.upstreamStatus, 422);
      assert.equal(kv.has(REMEMBER_MFA_CHALLENGE_KEY), true);
    }

    const capped = await completeRememberMfa(env, '111111', {
      clock: () => now + (MAX_REMEMBER_MFA_VERIFY_ATTEMPTS + 1) * 1000,
      fetchImpl: wrongFetch,
    });
    assert.equal(capped.ok, false);
    assert.equal(capped.code, 'REMEMBER_MFA_MAX_ATTEMPTS');
    assert.equal(kv.has(REMEMBER_MFA_CHALLENGE_KEY), false);
  });

  it('defers Slack notice when requested and completes a pending challenge via tryCompletePendingChallengeWithPushbullet', async () => {
    const { env, kv, notifications, notify } = createEnv();
    const pbEnv = { ...env, PUSHBULLET_API_KEY: 'pb-test' };
    const now = 1_796_805_000_000;

    const initRes = await initiateRememberMfa(
      pbEnv,
      { required: true, verification_token: 'vt-defer', expires_in: 1800 },
      {
        deferNotify: true,
        pushbulletBaselineIds: { 'd-1': ['old-1'] },
        fetchImpl: async () =>
          Response.json({
            code: 'ok',
            data: { certification: { masked_phone: '010-57**-**92', expires_in: 180 } },
          }),
        clock: () => now,
        notify,
      }
    );
    assert.equal(initRes.sent, true);
    assert.equal(notifications.length, 0);

    await notifyRememberMfaChallenge(
      pbEnv,
      { ...initRes, fallbackReason: 'PUSHBULLET_TIMEOUT' },
      { notify }
    );
    assert.equal(notifications.length, 1);
    assert.match(notifications[0], /PUSHBULLET_TIMEOUT/);

    const completed = await tryCompletePendingChallengeWithPushbullet(pbEnv, {
      clock: () => now + 5000,
      pushbulletFetchImpl: async (url) => {
        if (String(url).endsWith('/v2/devices')) {
          return Response.json({ devices: [{ iden: 'd-1', active: true, has_sms: true }] });
        }
        return Response.json({
          encrypted: false,
          threads: [
            {
              id: '1510',
              latest: {
                id: 'old-1',
                direction: 'incoming',
                timestamp: Math.floor(now / 1000),
                body: '[Web발신]\n[인증번호: 000000] 리멤버 인증번호를 입력해주세요.',
              },
            },
            {
              id: '1511',
              latest: {
                id: 'new-2',
                direction: 'incoming',
                timestamp: Math.floor(now / 1000) + 2,
                body: '[Web발신]\n[인증번호: 246810] 리멤버 인증번호를 입력해주세요.',
              },
            },
          ],
        });
      },
      fetchImpl: async (_url, init) => {
        const parsed = JSON.parse(String(init.body));
        assert.equal(parsed.code, '246810');
        assert.equal(parsed.verification_token, 'vt-defer');
        return Response.json({ code: 'ok', data: { device: { token: 'pb-done-tok' } } });
      },
    });
    assert.deepEqual(completed, { status: 'completed', key: 'auth:remember', length: 11 });
    assert.equal(kv.has(REMEMBER_MFA_CHALLENGE_KEY), false);
    assert.equal(await readPlatformSession(pbEnv, 'remember'), 'pb-done-tok');
  });

  it('consumes rejected 4xx SMS IDs in KV baseline, preserves transient 5xx IDs, and skips sentAt<=0 legacy challenges', async () => {
    const { env, kv, notify } = createEnv();
    const pbEnv = { ...env, PUSHBULLET_API_KEY: 'pb-test' };
    const now = 1_796_805_000_000;

    // 1) Legacy challenge with sentAt <= 0 safely returns no_code
    const { encrypt } = await import('@resume/shared/crypto');
    kv.set(
      REMEMBER_MFA_CHALLENGE_KEY,
      await encrypt(
        JSON.stringify({
          verificationToken: 'vt-legacy',
          maskedPhone: null,
          sentAt: 0,
          smsExpiresAt: now + 120_000,
          tokenExpiresAt: now + 1_800_000,
          attempts: 0,
        }),
        pbEnv
      )
    );
    const legacy = await tryCompletePendingChallengeWithPushbullet(pbEnv, { clock: () => now });
    assert.deepEqual(legacy, { status: 'no_code' });

    // 2) Upstream 422 rejects bad SMS once and marks message ID consumed so subsequent retries do not re-submit it
    kv.delete(REMEMBER_MFA_CHALLENGE_KEY);
    await initiateRememberMfa(
      pbEnv,
      { required: true, verification_token: 'vt-consume', expires_in: 1800 },
      {
        deferNotify: true,
        pushbulletBaselineIds: { 'd-1': ['old-1'] },
        fetchImpl: async () =>
          Response.json({ code: 'ok', data: { certification: { expires_in: 180 } } }),
        clock: () => now,
        notify,
      }
    );

    const pbFetchBad = async (url) => {
      if (String(url).endsWith('/v2/devices')) {
        return Response.json({ devices: [{ iden: 'd-1', active: true, has_sms: true }] });
      }
      return Response.json({
        encrypted: false,
        threads: [
          {
            id: '1510',
            latest: {
              id: 'bad-msg-1',
              direction: 'incoming',
              timestamp: Math.floor(now / 1000) + 2,
              body: '[Web발신]\n[인증번호: 999999] 리멤버 인증번호를 입력해주세요.',
            },
          },
        ],
      });
    };

    let verifyCalls = 0;
    const firstReject = await tryCompletePendingChallengeWithPushbullet(pbEnv, {
      clock: () => now + 3000,
      pushbulletFetchImpl: pbFetchBad,
      fetchImpl: async () => {
        verifyCalls += 1;
        return Response.json({ code: 'invalid_certification', message: 'bad' }, { status: 422 });
      },
    });
    assert.equal(firstReject.status, 'error');
    assert.equal(verifyCalls, 1);

    const secondTry = await tryCompletePendingChallengeWithPushbullet(pbEnv, {
      clock: () => now + 4000,
      pushbulletFetchImpl: pbFetchBad,
      fetchImpl: async () => {
        verifyCalls += 1;
        return Response.json({ code: 'ok', data: { device: { token: 'should-not-hit' } } });
      },
    });
    assert.deepEqual(secondTry, { status: 'no_code' });
    assert.equal(verifyCalls, 1);

    // 3) Upstream 500 preserves SMS ID so subsequent recovery completes with the same SMS
    const pbFetchGood = async (url) => {
      if (String(url).endsWith('/v2/devices')) {
        return Response.json({ devices: [{ iden: 'd-1', active: true, has_sms: true }] });
      }
      return Response.json({
        encrypted: false,
        threads: [
          {
            id: '1510',
            latest: {
              id: 'good-msg-2',
              direction: 'incoming',
              timestamp: Math.floor(now / 1000) + 5,
              body: '[Web발신]\n[인증번호: 654321] 리멤버 인증번호를 입력해주세요.',
            },
          },
        ],
      });
    };

    const transientFail = await tryCompletePendingChallengeWithPushbullet(pbEnv, {
      clock: () => now + 6000,
      pushbulletFetchImpl: pbFetchGood,
      fetchImpl: async () => Response.json({ code: 'upstream_err' }, { status: 500 }),
    });
    assert.equal(transientFail.status, 'error');

    const networkFail = await tryCompletePendingChallengeWithPushbullet(pbEnv, {
      clock: () => now + 6500,
      pushbulletFetchImpl: pbFetchGood,
      fetchImpl: async () => {
        throw new Error('network reset');
      },
    });
    assert.equal(networkFail.status, 'error');
    assert.equal(networkFail.code, 'REMEMBER_MFA_REQUEST_FAILED');

    const recoveredOk = await tryCompletePendingChallengeWithPushbullet(pbEnv, {
      clock: () => now + 7000,
      pushbulletFetchImpl: pbFetchGood,
      fetchImpl: async () =>
        Response.json({ code: 'ok', data: { device: { token: 'tok-500-rec' } } }),
    });
    assert.deepEqual(recoveredOk, { status: 'completed', key: 'auth:remember', length: 11 });
  });

  it('distinguishes HTTP 200 JSON error codes from HTTP 200 HTML blocks and rolls back explicit SMS send failures', async () => {
    const { env, kv, notify } = createEnv();
    const pbEnv = { ...env, PUSHBULLET_API_KEY: 'pb-test' };
    const now = 1_796_805_000_000;

    // 1) Four explicit 500 SMS request failures roll back slots so the 5th attempt still sends
    for (let i = 0; i < MAX_REMEMBER_MFA_SENDS_PER_DAY; i += 1) {
      await assert.rejects(
        initiateRememberMfa(
          pbEnv,
          { required: true, verification_token: `vt-err-${i}`, expires_in: 1800 },
          {
            fetchImpl: async () => Response.json({ code: 'upstream_down' }, { status: 500 }),
            clock: () => now + i * 1000,
            notify,
          }
        ),
        /500 upstream_down/
      );
    }

    const fifthOk = await initiateRememberMfa(
      pbEnv,
      { required: true, verification_token: 'vt-after-rollback', expires_in: 1800 },
      {
        deferNotify: true,
        pushbulletBaselineIds: { 'd-1': [] },
        fetchImpl: async () =>
          Response.json({ code: 'ok', data: { certification: { expires_in: 180 } } }),
        clock: () => now + 10_000,
        notify,
      }
    );
    assert.equal(fifthOk.sent, true);

    // 2) HTTP 200 non-JSON HTML error does not consume Pushbullet SMS ID or count attempts
    const pbFetchMsg = async (url) => {
      if (String(url).endsWith('/v2/devices')) {
        return Response.json({ devices: [{ iden: 'd-1', active: true, has_sms: true }] });
      }
      return Response.json({
        encrypted: false,
        threads: [
          {
            id: '1510',
            latest: {
              id: 'html-retry-msg',
              direction: 'incoming',
              timestamp: Math.floor(now / 1000) + 12,
              body: '[Web발신]\n[인증번호: 777888] 리멤버 인증번호를 입력해주세요.',
            },
          },
        ],
      });
    };

    const htmlErr = await tryCompletePendingChallengeWithPushbullet(pbEnv, {
      clock: () => now + 13_000,
      pushbulletFetchImpl: pbFetchMsg,
      fetchImpl: async () => new Response('<html>WAF Block</html>', { status: 200 }),
    });
    assert.equal(htmlErr.status, 'error');
    assert.equal(kv.has(REMEMBER_MFA_CHALLENGE_KEY), true);

    // Same SMS ID still works because 200 HTML did not mark it consumed
    const direct200Reject = await completeRememberMfa(pbEnv, '111222', {
      clock: () => now + 14_000,
      fetchImpl: async () =>
        Response.json({ code: 'invalid_certification', message: 'mismatch' }, { status: 200 }),
    });
    assert.equal(direct200Reject.ok, false);
    assert.equal(direct200Reject.rejected, true);
    assert.equal(direct200Reject.upstreamStatus, 200);

    const recoveredAfterHtml = await tryCompletePendingChallengeWithPushbullet(pbEnv, {
      clock: () => now + 15_000,
      pushbulletFetchImpl: pbFetchMsg,
      fetchImpl: async () =>
        Response.json({ code: 'ok', data: { device: { token: 'tok-after-html' } } }),
    });
    assert.deepEqual(recoveredAfterHtml, { status: 'completed', key: 'auth:remember', length: 14 });
  });
});
