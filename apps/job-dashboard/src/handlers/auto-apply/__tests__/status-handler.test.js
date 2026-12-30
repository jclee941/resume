import assert from 'node:assert/strict';
import { describe, it, test } from 'node:test';

import { encrypt } from '@resume/shared/crypto';

import { getAutoApplyStatus } from '../status-handler.js';

const ENCRYPTION_KEY = btoa('0123456789abcdef0123456789abcdef');

async function createEnv(sessions = {}) {
  const store = new Map();
  for (const [platform, cookie] of Object.entries(sessions)) {
    store.set(`auth:${platform}`, await encrypt(cookie, { ENCRYPTION_KEY }));
  }
  return { ENCRYPTION_KEY, SESSIONS: { get: async (key) => store.get(key) ?? null } };
}

describe('getAutoApplyStatus', () => {
  it('derives authenticated from the KV session of each platform', async () => {
    const env = await createEnv({ wanted: 'wanted-cookie' });
    const { platforms } = await (await getAutoApplyStatus(env)).json();
    assert.equal(platforms.wanted.authenticated, true);
    assert.equal(platforms.jobkorea.authenticated, false);
    assert.equal(platforms.linkedin.authenticated, false);
    assert.equal(platforms.remember.authenticated, false);
  });

  it('reports a JobKorea session as authenticated once it is stored', async () => {
    const env = await createEnv({ jobkorea: 'PLAY_SESSION=abc' });
    const { platforms } = await (await getAutoApplyStatus(env)).json();
    assert.equal(platforms.jobkorea.authenticated, true);
    assert.equal(platforms.wanted.authenticated, false);
  });

  it('reports JobKorea as authenticated when auth:jobkorea-trust device cookies are stored', async () => {
    const env = await createEnv({ 'jobkorea-trust': 'MemTwoFactorIdxList=1' });
    const { platforms } = await (await getAutoApplyStatus(env)).json();
    assert.equal(platforms.jobkorea.authenticated, true);
    assert.equal(platforms.wanted.authenticated, false);
  });

  it('reports saramin as disabled even when a session is stored', async () => {
    const env = await createEnv({ saramin: 'stale-cookie' });
    const body = await (await getAutoApplyStatus(env)).json();
    assert.equal(body.platforms.saramin.authenticated, false);
    assert.equal(body.platforms.saramin.disabled, true);
    assert.deepEqual(body.disabledPlatforms, ['saramin']);
    assert.equal(body.platforms.wanted.disabled, undefined);
  });

  it('keeps the existing response fields', async () => {
    const body = await (await getAutoApplyStatus(await createEnv())).json();
    for (const field of ['enabled', 'supportedPlatforms', 'todayApplications', 'remaining']) {
      assert.ok(field in body, field);
    }
    assert.equal(body.platforms.wanted.mode, 'direct');
  });
});

function database(failure, enabled = true) {
  return {
    prepare(sql) {
      return {
        bind() {
          return {
            async all() {
              if (failure === 'config') throw new Error('D1 unavailable');
              return {
                results: [
                  { key: 'auto_apply_enabled', value: String(enabled) },
                  { key: 'max_daily_applications', value: '30' },
                  { key: 'min_match_score', value: '60' },
                ],
              };
            },
            async first() {
              if (
                failure === 'counts' ||
                (failure === 'platform-count' && sql.includes('source =')) ||
                (failure === 'approvals' &&
                  (sql.includes('approval_requests') || sql.includes('status IN')))
              ) {
                throw new Error('D1 unavailable');
              }
              if (failure === 'legacy-approvals' && sql.includes('approval_requests')) {
                throw new Error('no such table: approval_requests');
              }
              return { count: sql.includes('status IN') ? 2 : 7 };
            },
          };
        },
      };
    },
  };
}

for (const [name, enabled, runtimeSwitch, bound, available] of [
  ['all start prerequisites met', true, 'true', true, true],
  ['configuration disabled', false, 'true', true, false],
  ['runtime switch off', true, 'false', true, false],
  ['workflow missing', true, 'true', false, false],
]) {
  test(`live start availability with ${name}`, async () => {
    const env = {
      JOB_DB: database(undefined, enabled),
      AUTO_APPLY_CRON_ENABLED: runtimeSwitch,
      APPLICATION_WORKFLOW: bound
        ? { create: () => assert.fail('status started a workflow') }
        : undefined,
    };
    const response = await getAutoApplyStatus(env);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.enabled, enabled);
    assert.equal(body.liveStartEnabled, available);
  });
}

test('status reports stored configuration and application counts', async () => {
  const response = await getAutoApplyStatus({ JOB_DB: database() });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.enabled, true);
  assert.equal(body.todayApplications, 7);
  assert.equal(body.remaining, 23);
  assert.equal(body.minMatchScore, 60);
  assert.equal(body.pendingApprovals, 2);
});

for (const failure of ['config', 'counts', 'platform-count', 'approvals']) {
  test(`status reports unavailable storage when ${failure} reads fail`, async () => {
    const response = await getAutoApplyStatus({ JOB_DB: database(failure) });
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.code, 'AUTOMATION_STATUS_UNAVAILABLE');
    assert.equal('enabled' in body, false);
    assert.equal(JSON.stringify(body).includes('D1 unavailable'), false);
  });
}

test('status keeps disabled defaults when the database binding is absent', async () => {
  const response = await getAutoApplyStatus({});
  assert.equal(response.status, 200);
  assert.equal((await response.json()).enabled, false);
});

test('status preserves legacy pending-approval counting', async () => {
  const response = await getAutoApplyStatus({ JOB_DB: database('legacy-approvals') });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).pendingApprovals, 2);
});

test('status reports container-ats readiness for all external ATS platforms when bound with token', async () => {
  const response = await getAutoApplyStatus({
    JOB_DB: database(),
    ATS_RUNNER: {
      idFromName: (name) => name,
      get: () => ({ fetch: async () => assert.fail('status called container') }),
    },
    ATS_RUNNER_TOKEN: 'configured-token',
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.atsRunner, {
    bound: true,
    tokenConfigured: true,
    ready: true,
    platforms: ['greenhouse', 'lever', 'ashby', 'greeting'],
  });
  for (const platform of ['greenhouse', 'lever', 'ashby', 'greeting']) {
    assert.ok(body.supportedPlatforms.includes(platform), platform);
    assert.deepEqual(body.platforms[platform], {
      todayApplications: 7,
      mode: 'container-ats',
      submissions: 'approval-gated',
      containerReady: true,
      pendingApprovals: 2,
    });
  }
  assert.deepEqual(body.dryRun, {
    enabledByDefault: true,
    atsAdapters: ['greenhouse', 'lever', 'ashby'],
  });
});

test('status keeps legacy dry-run ATS entries when container binding or token is missing', async () => {
  for (const env of [
    { JOB_DB: database() },
    {
      JOB_DB: database(),
      ATS_RUNNER: {
        idFromName: (name) => name,
        get: () => ({ fetch: async () => assert.fail('status called container') }),
      },
    },
  ]) {
    const response = await getAutoApplyStatus(env);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.atsRunner.ready, false);
    for (const platform of ['greenhouse', 'lever', 'ashby', 'greeting']) {
      assert.ok(body.supportedPlatforms.includes(platform), platform);
      assert.deepEqual(body.platforms[platform], {
        todayApplications: 0,
        mode: 'dry-run',
        redacted: true,
        submissions: 'disabled',
        pendingApprovals: 2,
      });
    }
  }
});

test('status reports per-platform pendingApprovals for direct, external ATS, and discovery platforms', async () => {
  const db = {
    prepare(sql) {
      return {
        bind() {
          return {
            async all() {
              if (sql.includes('GROUP BY platform')) {
                return {
                  results: [
                    { platform: 'jobkorea', count: 36 },
                    { platform: 'wanted', count: 23 },
                    { platform: 'jumpit', count: 7 },
                    { platform: 'greenhouse', count: 2 },
                  ],
                };
              }
              return {
                results: [
                  { key: 'auto_apply_enabled', value: 'true' },
                  { key: 'max_daily_applications', value: '10' },
                  { key: 'min_match_score', value: '62' },
                ],
              };
            },
            async first() {
              if (sql.includes('FROM config WHERE key = ?')) {
                return { value: JSON.stringify({ enabled: true }) };
              }
              if (sql.includes('FROM approval_requests')) return { count: 68 };
              return { count: 0 };
            },
          };
        },
      };
    },
  };
  const response = await getAutoApplyStatus({
    JOB_DB: db,
    ATS_RUNNER: {
      idFromName: (name) => name,
      get: () => ({ fetch: async () => assert.fail('status called container') }),
    },
    ATS_RUNNER_TOKEN: 'tok',
    T3_DEFECT_WEBHOOK_URL: 'https://relay.t3.codes/v1/hooks/demo',
    T3_DEFECT_WEBHOOK_SECRET: 'hmac-secret',
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.pendingApprovals, 68);
  assert.deepEqual(body.pendingApprovalsByPlatform, {
    jobkorea: 36,
    wanted: 23,
    jumpit: 7,
    greenhouse: 2,
  });
  assert.equal(body.platforms.jobkorea.pendingApprovals, 36);
  assert.equal(body.platforms.wanted.pendingApprovals, 23);
  assert.equal(body.platforms.remember.pendingApprovals, 0);
  assert.equal(body.platforms.greenhouse.pendingApprovals, 2);
  assert.equal(body.platforms.lever.pendingApprovals, 0);
  assert.equal(body.platforms.ashby.pendingApprovals, 0);
  assert.equal(body.platforms.greeting.pendingApprovals, 0);
  assert.deepEqual(body.t3DefectWebhook, {
    configured: true,
    enabled: true,
    ready: true,
  });
});
