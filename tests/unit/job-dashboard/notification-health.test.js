const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { describe, test, expect, beforeAll, afterEach } = require('@jest/globals');

async function signSlackRequest(secret, timestamp, body) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(`v0:${timestamp}:${body}`));
  const hex = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `v0=${hex}`;
}

describe('/api/health/notifications and /api/webhooks/slack', () => {
  let Router;
  let registerHealthRoutes;
  let worker;
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    jest.unstable_mockModule(
      'cloudflare:workers',
      () => ({ DurableObject: class {}, WorkerEntrypoint: class {}, WorkflowEntrypoint: class {} }),
      { virtual: true }
    );
    ({ Router } = await import('../../../apps/job-dashboard/src/router.js'));
    ({ registerHealthRoutes } = await import('../../../apps/job-dashboard/src/routes/health.js'));
    ({ default: worker } = await import('../../../apps/job-dashboard/src/index.js'));
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    jest.restoreAllMocks();
  });

  async function requestNotificationsHealth(env) {
    const router = new Router();
    registerHealthRoutes(router, { env });
    return router.handle(
      new Request('https://resume.jclee.me/api/health/notifications'),
      new URL('https://resume.jclee.me/api/health/notifications')
    );
  }

  function makeWorkerEnv(extra = {}) {
    const database = new DatabaseSync(':memory:');
    database.exec(readFileSync(join(__dirname, '../../../apps/job-dashboard/schema.sql'), 'utf8'));
    return {
      database,
      env: {
        ENVIRONMENT: 'test',
        ADMIN_TOKEN: 'test-admin-token',
        ENCRYPTION_KEY: btoa('0123456789abcdef0123456789abcdef'),
        RATE_LIMIT_KV: {
          get: jest.fn(async () => null),
          put: jest.fn(async () => {}),
        },
        NONCE_KV: {
          get: jest.fn(async () => null),
          put: jest.fn(async () => {}),
        },
        SESSIONS: {
          get: jest.fn(async () => null),
          put: jest.fn(async () => {}),
        },
        JOB_DB: {
          prepare: jest.fn((sql) => ({
            bind: (...values) => ({
              first: async () => database.prepare(sql).get(...values) || null,
              all: async () => ({ results: database.prepare(sql).all(...values) }),
              run: async () => ({ meta: database.prepare(sql).run(...values) }),
            }),
          })),
        },
        ...extra,
      },
    };
  }

  test('returns 200 healthy when SLACK_WEBHOOK_URL is valid https', async () => {
    const res = await requestNotificationsHealth({
      NOTIFICATION_QUEUE: {},
      RATE_LIMIT_KV: {},
      SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/placeholder/test/webhook',
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.status).toBe('healthy');
    expect(body.checks.slackAPI).toMatchObject({ name: 'slackAPI', healthy: true });
  });

  test('returns 200 healthy when SLACK_BOT_TOKEN and SLACK_CHANNEL_ID are configured', async () => {
    const res = await requestNotificationsHealth({
      NOTIFICATION_QUEUE: {},
      RATE_LIMIT_KV: {},
      SLACK_BOT_TOKEN: 'fake-slack-bot-token',
      SLACK_CHANNEL_ID: 'C12345',
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.status).toBe('healthy');
    expect(body.checks.slackAPI).toMatchObject({ name: 'slackAPI', healthy: true });
  });

  test('returns 503 degraded when Slack credentials are missing, invalid URL, or Bot API lacks SLACK_CHANNEL_ID', async () => {
    for (const env of [
      { NOTIFICATION_QUEUE: {}, RATE_LIMIT_KV: {} },
      { NOTIFICATION_QUEUE: {}, RATE_LIMIT_KV: {}, SLACK_BOT_TOKEN: 'fake-slack-bot-token' },
      {
        NOTIFICATION_QUEUE: {},
        RATE_LIMIT_KV: {},
        SLACK_WEBHOOK_URL: 'http://hooks.slack.com/services/placeholder/test/webhook',
      },
      { NOTIFICATION_QUEUE: {}, RATE_LIMIT_KV: {}, SLACK_WEBHOOK_URL: 'not-a-url' },
    ]) {
      const res = await requestNotificationsHealth(env);
      const body = await res.json();

      expect(res.status).toBe(503);
      expect(body.status).toBe('degraded');
      expect(body.checks.slackAPI).toMatchObject({ name: 'slackAPI', healthy: false });
    }
  });

  test('POST /job/api/webhooks/slack reaches SlackWebhookHandler through Worker middleware without admin/CSRF tokens and updates D1 via waitUntil', async () => {
    const secret = 'test-signing-secret';
    const { database, env } = makeWorkerEnv({
      SLACK_SIGNING_SECRET: secret,
      SLACK_CHANNEL_ID: 'C12345',
    });
    database
      .prepare(
        `INSERT INTO application_workflows (
          id, status, trigger_type, started_at
        ) VALUES (?, 'paused', 'manual', datetime('now'))`
      )
      .run('wf-1');
    database
      .prepare(
        `INSERT INTO approval_requests (
          id, workflow_id, job_id, job_title, company, platform, match_score, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`
      )
      .run('approval-wf-ats:123', 'wf-1', 'job-1', 'Security Engineer', 'Example', 'wanted', 85);

    globalThis.fetch = jest.fn(async () => new Response('ok', { status: 200 }));
    const now = String(Math.floor(Date.now() / 1000));
    const formBody = new URLSearchParams({
      payload: JSON.stringify({
        type: 'block_actions',
        channel: { id: 'C12345' },
        response_url: 'https://hooks.slack.com/actions/placeholder/test',
        actions: [{ action_id: 'approve_application', value: 'approval-wf-ats:123' }],
      }),
    }).toString();
    const pending = [];
    const ctx = { waitUntil: jest.fn((promise) => pending.push(promise)) };

    try {
      const res = await worker.fetch(
        new Request('https://resume.jclee.me/job/api/webhooks/slack', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'X-Slack-Request-Timestamp': now,
            'X-Slack-Signature': await signSlackRequest(secret, now, formBody),
          },
          body: formBody,
        }),
        env,
        ctx
      );

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
      await Promise.all(pending);

      const updated = database
        .prepare('SELECT status, reviewed_by FROM approval_requests WHERE id = ?')
        .get('approval-wf-ats:123');
      expect(updated).toEqual({ status: 'approved', reviewed_by: 'slack' });
    } finally {
      database.close();
    }
  });

  test('GET /job/health schedules allowed-path rate-limit KV write via waitUntil without blocking the response', async () => {
    let resolvePut;
    const pending = [];
    const env = {
      ENVIRONMENT: 'test',
      RATE_LIMIT_KV: {
        get: jest.fn(async () => null),
        put: jest.fn(
          () =>
            new Promise((resolve) => {
              resolvePut = resolve;
            })
        ),
      },
      JOB_DB: {
        prepare: jest.fn(() => ({
          first: async () => ({ 1: 1 }),
        })),
      },
    };
    const ctx = { waitUntil: jest.fn((promise) => pending.push(promise)) };

    const res = await worker.fetch(new Request('https://resume.jclee.me/job/health'), env, ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'ok', database: 'connected' });
    expect(env.RATE_LIMIT_KV.put).toHaveBeenCalledTimes(1);

    resolvePut();
    await Promise.all(pending);
  });
});
