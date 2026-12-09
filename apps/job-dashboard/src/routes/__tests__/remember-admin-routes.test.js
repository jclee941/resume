import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { encrypt } from '@resume/shared/crypto';
import { Router } from '../../router.js';
import { REMEMBER_MFA_CHALLENGE_KEY } from '../../services/remember/remember-mfa.js';
import { registerAdminRoutes } from '../admin.js';

const ENCRYPTION_KEY = btoa('0123456789abcdef0123456789abcdef');
const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

function createAdminHarness({ withWorkflow = true, withConfig = true } = {}) {
  const kv = new Map();
  const startedWorkflows = [];
  const env = {
    REMEMBER_EMAIL: 'me@example.com',
    REMEMBER_PASSWORD: 'secret',
    REMEMBER_DEVICE_ID: 'device-route',
    ENCRYPTION_KEY: withConfig ? ENCRYPTION_KEY : undefined,
    SESSIONS: {
      get: async (key) => kv.get(key) ?? null,
      put: async (key, value) => void kv.set(key, value),
      delete: async (key) => void kv.delete(key),
    },
    RESUME_SYNC_WORKFLOW: withWorkflow
      ? {
          create: async (opts) => {
            startedWorkflows.push(opts);
            return { id: 'wf-admin-1' };
          },
        }
      : undefined,
  };
  const router = new Router();
  registerAdminRoutes(router, {
    env: /** @type {any} */ (env),
    diagnostics: { checkBindings: async () => new Response('ok') },
    log: { error: () => {} },
  });
  return {
    kv,
    startedWorkflows,
    call: (path, init = {}) => {
      const targetUrl = `https://resume.jclee.me${path}`;
      return router.handle(new Request(targetUrl, { method: 'POST', ...init }), new URL(targetUrl));
    },
  };
}

async function seedChallenge(kv, overrides = {}) {
  const now = Date.now();
  kv.set(
    REMEMBER_MFA_CHALLENGE_KEY,
    await encrypt(
      JSON.stringify({
        verificationToken: 'vt-admin',
        maskedPhone: '010-57**-**92',
        sentAt: now,
        smsExpiresAt: now + 180_000,
        tokenExpiresAt: now + 1_800_000,
        attempts: 0,
        ...overrides,
      }),
      { ENCRYPTION_KEY }
    )
  );
}

describe('Remember admin routes status mapping', () => {
  it('POST /api/remember/refresh-session returns 200 on direct token mint and 202 when MFA is initiated', async () => {
    const direct = createAdminHarness();
    globalThis.fetch = async () =>
      Response.json({ code: 'ok', data: { device: { token: 'direct-tok' } } });
    const res200 = await direct.call('/api/remember/refresh-session');
    assert.equal(res200.status, 200);
    assert.equal((await res200.json()).ok, true);

    const mfa = createAdminHarness();
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('/auths/login')) {
        return Response.json({
          code: 'ok',
          data: { mfa: { required: true, verification_token: 'vt-202', expires_in: 1800 } },
        });
      }
      return Response.json({
        code: 'ok',
        data: { certification: { masked_phone: '010-57**-**92', expires_in: 180 } },
      });
    };
    const res202 = await mfa.call('/api/remember/refresh-session');
    assert.equal(res202.status, 202);
    const body202 = await res202.json();
    assert.equal(body202.mfaInitiated, true);
    assert.equal(body202.code, 'REMEMBER_MFA_REQUIRED');
  });

  it('POST /api/remember/refresh-session maps send limit to 429, upstream error to 502, and missing config to 503', async () => {
    const limited = createAdminHarness();
    const today = new Date().toISOString().slice(0, 10);
    limited.kv.set(`remember:mfa:sends:${today}`, '4');
    globalThis.fetch = async () =>
      Response.json({
        code: 'ok',
        data: { mfa: { required: true, verification_token: 'vt-lim', expires_in: 1800 } },
      });
    assert.equal((await limited.call('/api/remember/refresh-session')).status, 429);

    const brokenSms = createAdminHarness();
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('/auths/login')) {
        return Response.json({
          code: 'ok',
          data: { mfa: { required: true, verification_token: 'vt-502', expires_in: 1800 } },
        });
      }
      return Response.json({ code: 'upstream_err' }, { status: 500 });
    };
    assert.equal((await brokenSms.call('/api/remember/refresh-session')).status, 502);

    const missingCfg = createAdminHarness({ withConfig: false });
    globalThis.fetch = async () =>
      Response.json({
        code: 'ok',
        data: { mfa: { required: true, verification_token: 'vt-503', expires_in: 1800 } },
      });
    assert.equal((await missingCfg.call('/api/remember/refresh-session')).status, 503);
  });

  it('POST /api/remember/refresh-session returns 200 when Pushbullet auto-verifies MFA', async () => {
    const kv = new Map();
    const env = {
      REMEMBER_EMAIL: 'me@example.com',
      REMEMBER_PASSWORD: 'secret',
      REMEMBER_DEVICE_ID: 'device-route',
      ENCRYPTION_KEY,
      PUSHBULLET_API_KEY: 'pb-route-key',
      SESSIONS: {
        get: async (key) => kv.get(key) ?? null,
        put: async (key, value) => void kv.set(key, value),
        delete: async (key) => void kv.delete(key),
      },
    };
    const router = new Router();
    registerAdminRoutes(router, {
      env: /** @type {any} */ (env),
      diagnostics: { checkBindings: async () => new Response('ok') },
      log: { error: () => {} },
    });

    const futureS = Math.floor(Date.now() / 1000) + 5;
    let pbThreadReads = 0;
    globalThis.fetch = async (url) => {
      const target = String(url);
      if (target.includes('api.pushbullet.com/v2/devices')) {
        return Response.json({ devices: [{ iden: 'd-rt', active: true, has_sms: true }] });
      }
      if (target.includes('api.pushbullet.com/v2/permanents/')) {
        pbThreadReads += 1;
        return Response.json({
          encrypted: false,
          threads:
            pbThreadReads === 1
              ? []
              : [
                  {
                    id: '1510',
                    latest: {
                      id: 'rt-1',
                      direction: 'incoming',
                      timestamp: futureS,
                      body: '[Web발신]\n[인증번호: 778899] 리멤버 인증번호를 입력해주세요.',
                    },
                  },
                ],
        });
      }
      if (target.endsWith('/auths/login')) {
        return Response.json({
          code: 'ok',
          data: { mfa: { required: true, verification_token: 'vt-rt-pb', expires_in: 1800 } },
        });
      }
      if (target.endsWith('/sessions/mfa/sms')) {
        return Response.json({
          code: 'ok',
          data: { certification: { masked_phone: '010-57**-**92', expires_in: 180 } },
        });
      }
      return Response.json({ code: 'ok', data: { device: { token: 'rt-pb-token' } } });
    };

    const targetUrl = 'https://resume.jclee.me/api/remember/refresh-session';
    const res = await router.handle(new Request(targetUrl, { method: 'POST' }), new URL(targetUrl));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.mfaCompleted, true);
    assert.equal(body.mfaSource, 'pushbullet');
  });

  it('POST /api/remember/mfa/verify maps 200 (with/without triggerSync), 400, 409, 422, 429, 502, and 503', async () => {
    const harness = createAdminHarness();

    assert.equal(
      (await harness.call('/api/remember/mfa/verify', { body: '{bad json' })).status,
      400
    );
    assert.equal(
      (await harness.call('/api/remember/mfa/verify', { body: JSON.stringify({ code: 'abc' }) }))
        .status,
      400
    );
    assert.equal(
      (await harness.call('/api/remember/mfa/verify', { body: JSON.stringify({ code: '123456' }) }))
        .status,
      409
    );

    await seedChallenge(harness.kv);
    globalThis.fetch = async () =>
      Response.json({ code: 'invalid_certification', message: 'bad' }, { status: 422 });
    assert.equal(
      (await harness.call('/api/remember/mfa/verify', { body: JSON.stringify({ code: '123456' }) }))
        .status,
      422
    );

    await seedChallenge(harness.kv);
    globalThis.fetch = async () =>
      Response.json({ code: 'upstream_down', message: 'unavailable' }, { status: 500 });
    assert.equal(
      (await harness.call('/api/remember/mfa/verify', { body: JSON.stringify({ code: '123456' }) }))
        .status,
      502
    );

    await seedChallenge(harness.kv, { attempts: 4 });
    globalThis.fetch = async () =>
      Response.json({ code: 'invalid_certification', message: 'bad' }, { status: 422 });
    assert.equal(
      (await harness.call('/api/remember/mfa/verify', { body: JSON.stringify({ code: '123456' }) }))
        .status,
      429
    );

    await seedChallenge(harness.kv);
    globalThis.fetch = async () =>
      Response.json({ code: 'ok', data: { device: { token: 'verified-tok' } } });
    const noSyncRes = await harness.call('/api/remember/mfa/verify', {
      body: JSON.stringify({ code: '123456', triggerSync: false }),
    });
    assert.equal(noSyncRes.status, 200);
    assert.equal((await noSyncRes.json()).syncInstanceId, undefined);
    assert.equal(harness.startedWorkflows.length, 0);

    await seedChallenge(harness.kv);
    const syncRes = await harness.call('/api/remember/mfa/verify', {
      body: JSON.stringify({ code: '123456' }),
    });
    assert.equal(syncRes.status, 200);
    assert.equal((await syncRes.json()).syncInstanceId, 'wf-admin-1');
    assert.equal(harness.startedWorkflows.length, 1);

    const missingCfg = createAdminHarness({ withConfig: false });
    assert.equal(
      (
        await missingCfg.call('/api/remember/mfa/verify', {
          body: JSON.stringify({ code: '123456' }),
        })
      ).status,
      503
    );

    // Rejects non-boolean triggerSync (400 INVALID_TRIGGER_SYNC) without running workflow
    const badSync = createAdminHarness();
    const badSyncRes = await badSync.call('/api/remember/mfa/verify', {
      body: JSON.stringify({ code: '123456', triggerSync: 'false' }),
    });
    assert.equal(badSyncRes.status, 400);
    assert.equal((await badSyncRes.json()).code, 'INVALID_TRIGGER_SYNC');
    assert.equal(badSync.startedWorkflows.length, 0);

    // Maps HTTP 200 non-ok code -> 422, HTTP 200 non-JSON HTML -> 502, and invalidated token -> 409
    await seedChallenge(harness.kv);
    globalThis.fetch = async () =>
      Response.json({ code: 'invalid_certification', message: 'bad' }, { status: 200 });
    assert.equal(
      (await harness.call('/api/remember/mfa/verify', { body: JSON.stringify({ code: '123456' }) }))
        .status,
      422
    );

    globalThis.fetch = async () => new Response('<html>blocked</html>', { status: 200 });
    assert.equal(
      (await harness.call('/api/remember/mfa/verify', { body: JSON.stringify({ code: '123456' }) }))
        .status,
      502
    );

    globalThis.fetch = async () =>
      Response.json({ code: 'mfa_token_invalid', message: 'expired' }, { status: 200 });
    assert.equal(
      (await harness.call('/api/remember/mfa/verify', { body: JSON.stringify({ code: '123456' }) }))
        .status,
      409
    );

    // Missing SESSIONS.get returns 503 on refresh-session
    const partialKvRouter = new Router();
    registerAdminRoutes(partialKvRouter, {
      env: /** @type {any} */ ({ SESSIONS: { put: async () => {} } }),
      diagnostics: { checkBindings: async () => new Response('ok') },
      log: { error: () => {} },
    });
    const refreshUrl = 'https://resume.jclee.me/api/remember/refresh-session';
    const missingGetRes = await partialKvRouter.handle(
      new Request(refreshUrl, { method: 'POST' }),
      new URL(refreshUrl)
    );
    assert.equal(missingGetRes.status, 503);
  });
});
