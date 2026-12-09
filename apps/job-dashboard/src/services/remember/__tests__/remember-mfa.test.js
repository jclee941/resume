import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { readPlatformSession } from '../../platform-session.js';
import {
  MAX_REMEMBER_MFA_SENDS_PER_DAY,
  MAX_REMEMBER_MFA_VERIFY_ATTEMPTS,
  REMEMBER_MFA_CHALLENGE_KEY,
  completeRememberMfa,
  initiateRememberMfa,
  peekActiveRememberMfaChallenge,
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
});
