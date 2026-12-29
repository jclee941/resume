import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';

import { createSqliteD1 } from '../../application-history/__tests__/history-test-kit.js';
import { SlackWebhookHandler } from '../../../handlers/slack-webhook-handler.js';
import { respondToSlackResponseUrl, sendSlackNotification } from '../delivery.js';
import {
  SLACK_MFA_PUSHBULLET_TIMEOUT_MS,
  handleSlackCommand,
  handleSlackInteraction,
} from '../slack-commands.js';

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  mock.restoreAll();
});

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

function makeApprovalService(rows = ['approval-wf-1-job-9']) {
  const set = new Set(rows);
  const writes = [];
  return {
    writes,
    service: {
      slackBotToken: 'fake-slack-bot-token',
      slackChannelId: 'C12345',
      rateLimiter: {
        checkLimit: async () => ({ allowed: true, remaining: 19, resetTime: Date.now() + 60_000 }),
        consume: async () => ({ allowed: true, remaining: 18, resetTime: Date.now() + 60_000 }),
      },
      env: {
        SESSIONS: { put: async () => {} },
        JOB_DB: {
          prepare(sql) {
            return {
              bind(...args) {
                return {
                  async run() {
                    const id = args.at(-1);
                    const changes = set.has(id) ? 1 : 0;
                    if (changes && sql.includes('approval_requests')) {
                      writes.push({ status: args[0], id });
                    }
                    return { meta: { changes } };
                  },
                  async first() {
                    if (sql.includes('COUNT(*)')) {
                      return { total: 2, applied: 1, pending: 1, failed: 0 };
                    }
                    return null;
                  },
                };
              },
            };
          },
        },
      },
    },
  };
}

describe('Slack interactions and commands', () => {
  it('reports invalid action payload when actions array is absent or malformed', async () => {
    assert.deepEqual(await handleSlackInteraction({}, {}), {
      handled: false,
      reason: 'invalid_action_payload',
    });
    assert.deepEqual(
      await handleSlackInteraction(
        {},
        { actions: [{ action_id: 'approve_application', value: '' }] }
      ),
      { handled: false, reason: 'invalid_action_payload' }
    );
  });

  it('handles approve_application with colon-containing IDs and replies via Slack response_url', async () => {
    const fetchMock = mock.fn(async () => new Response('ok', { status: 200 }));
    globalThis.fetch = fetchMock;
    const { service, writes } = makeApprovalService(['approval-wf-ats:123']);

    const result = await handleSlackInteraction(service, {
      type: 'block_actions',
      response_url: 'https://hooks.slack.com/actions/placeholder/test',
      actions: [{ action_id: 'approve_application', value: 'approval-wf-ats:123' }],
    });

    assert.equal(result.handled, true);
    assert.equal(result.action, 'approve');
    assert.equal(result.applicationId, 'approval-wf-ats:123');
    assert.deepEqual(writes, [{ status: 'approved', id: 'approval-wf-ats:123' }]);
    assert.equal(fetchMock.mock.callCount(), 1);
    assert.equal(
      fetchMock.mock.calls[0].arguments[0],
      'https://hooks.slack.com/actions/placeholder/test'
    );
    assert.equal(fetchMock.mock.calls[0].arguments[1].redirect, 'manual');
  });

  it('blocks 3xx redirects without retrying on both sendSlackNotification and respondToSlackResponseUrl', async () => {
    const fetchMock = mock.fn(
      async () => new Response('', { status: 302, headers: { Location: 'https://evil.example' } })
    );
    globalThis.fetch = fetchMock;

    const sendRes = await sendSlackNotification(
      {
        slackBotToken: 'xoxb-test',
        slackChannelId: 'C123',
        rateLimiter: { checkLimit: async () => ({ allowed: true }), consume: async () => {} },
      },
      { text: 'hello' }
    );
    assert.equal(sendRes.sent, false);
    assert.equal(sendRes.reason, 'redirect_blocked');
    assert.equal(sendRes.status, 302);
    assert.equal(fetchMock.mock.callCount(), 1);
    assert.equal(fetchMock.mock.calls[0].arguments[1].redirect, 'manual');

    const replyRes = await respondToSlackResponseUrl(
      'https://hooks.slack.com/actions/placeholder/test',
      { text: 'hi' }
    );
    assert.equal(replyRes.sent, false);
    assert.equal(replyRes.reason, 'redirect_blocked');
    assert.equal(replyRes.status, 302);
    assert.equal(fetchMock.mock.callCount(), 2);
    assert.equal(fetchMock.mock.calls[1].arguments[1].redirect, 'manual');
  });

  it('handles /status slash command using response_url', async () => {
    const fetchMock = mock.fn(async () => new Response('ok', { status: 200 }));
    globalThis.fetch = fetchMock;
    const { service } = makeApprovalService();

    await handleSlackCommand(service, '/status', [], {
      response_url: 'https://hooks.slack.com/commands/placeholder/test',
    });

    assert.equal(fetchMock.mock.callCount(), 1);
    const body = JSON.parse(fetchMock.mock.calls[0].arguments[1].body);
    assert.match(body.text, /\*Total:\* 2/);
    assert.match(body.text, /\*Pending Approval:\* 1/);
  });

  it('counts real pending approval_requests and today failed applications in /status against SQLite', async () => {
    const fetchMock = mock.fn(async () => new Response('ok', { status: 200 }));
    globalThis.fetch = fetchMock;
    const db = createSqliteD1();
    const today = new Date().toISOString().slice(0, 10);
    db.sqlite
      .prepare(
        `INSERT INTO application_workflows (id, status, trigger_type, started_at, data)
         VALUES ('wf-status', 'completed', 'cron-auto-apply', ?, '{}')`
      )
      .run(`${today}T00:00:00.000Z`);
    db.sqlite
      .prepare(
        `INSERT INTO applications (id, source, position, company, status, applied_at, created_at, updated_at)
         VALUES ('app-1', 'wanted', 'Sec', 'CorpA', 'applied', ?, ?, ?)`
      )
      .run(`${today}T01:00:00.000Z`, `${today}T01:00:00.000Z`, `${today}T01:00:00.000Z`);
    db.sqlite
      .prepare(
        `INSERT INTO applications (id, source, position, company, status, applied_at, created_at, updated_at)
         VALUES ('app-2', 'jobkorea', 'Sec', 'CorpB', 'failed', NULL, ?, ?)`
      )
      .run(`${today}T02:00:00.000Z`, `${today}T02:00:00.000Z`);
    for (const id of ['req-1', 'req-2', 'req-3']) {
      db.sqlite
        .prepare(
          `INSERT INTO approval_requests (id, workflow_id, job_id, job_title, company, platform, match_score, status)
           VALUES (?, 'wf-status', ?, 'Sec', 'Corp', 'wanted', 85, 'pending')`
        )
        .run(id, id);
    }

    await handleSlackCommand(
      {
        env: { JOB_DB: db, SESSIONS: { put: async () => {} } },
        rateLimiter: { checkLimit: async () => ({ allowed: true }), consume: async () => {} },
      },
      '/status',
      [],
      { response_url: 'https://hooks.slack.com/commands/placeholder/test' }
    );

    const body = JSON.parse(fetchMock.mock.calls[0].arguments[1].body);
    assert.match(body.text, /\*Total:\* 2/);
    assert.match(body.text, /\*Applied:\* 1/);
    assert.match(body.text, /\*Pending Approval:\* 3/);
    assert.match(body.text, /\*Failed:\* 1/);
  });

  it('escapes Slack mrkdwn tokens in /pending output for external postings', async () => {
    const fetchMock = mock.fn(async () => new Response('ok', { status: 200 }));
    globalThis.fetch = fetchMock;
    const db = createSqliteD1();
    db.sqlite
      .prepare(
        `INSERT INTO application_workflows (id, status, trigger_type, started_at, data)
         VALUES ('wf-esc', 'completed', 'cron-auto-apply', '2026-10-15T00:00:00Z', '{}')`
      )
      .run();
    db.sqlite
      .prepare(
        `INSERT INTO approval_requests (id, workflow_id, job_id, job_title, company, platform, match_score, status)
         VALUES ('req-esc', 'wf-esc', 'job-1', '<https://evil.example|Click> & <!channel>', 'Corp <A&B>', 'wanted', 90, 'pending')`
      )
      .run();

    await handleSlackCommand(
      {
        env: { JOB_DB: db, SESSIONS: { put: async () => {} } },
        rateLimiter: { checkLimit: async () => ({ allowed: true }), consume: async () => {} },
      },
      '/pending',
      [],
      { response_url: 'https://hooks.slack.com/commands/placeholder/test' }
    );

    const body = JSON.parse(fetchMock.mock.calls[0].arguments[1].body);
    assert.equal(body.text.includes('<!channel>'), false);
    assert.equal(body.text.includes('<https://evil.example|Click>'), false);
    assert.match(body.text, /Corp &lt;A&amp;B&gt;/);
    assert.match(body.text, /&lt;!channel&gt;/);
  });
});

describe('SlackWebhookHandler', () => {
  it('fails closed with 503 when SLACK_SIGNING_SECRET is missing', async () => {
    const handler = new SlackWebhookHandler({});
    const res = await handler.handleWebhook(
      new Request('https://resume.jclee.me/job/webhooks/slack', { method: 'POST', body: '{}' })
    );
    assert.equal(res.status, 503);
  });

  it('rejects expired timestamps and invalid signatures with 401', async () => {
    const secret = 'test-signing-secret';
    const handler = new SlackWebhookHandler({ SLACK_SIGNING_SECRET: secret });
    const now = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({ type: 'url_verification', challenge: 'abc' });

    const expiredTs = String(now - 600);
    const expiredSig = await signSlackRequest(secret, expiredTs, body);
    const expiredRes = await handler.handleWebhook(
      new Request('https://resume.jclee.me/job/webhooks/slack', {
        method: 'POST',
        headers: {
          'X-Slack-Request-Timestamp': expiredTs,
          'X-Slack-Signature': expiredSig,
        },
        body,
      })
    );
    assert.equal(expiredRes.status, 401);

    const badSigRes = await handler.handleWebhook(
      new Request('https://resume.jclee.me/job/webhooks/slack', {
        method: 'POST',
        headers: {
          'X-Slack-Request-Timestamp': String(now),
          'X-Slack-Signature': 'v0=invalid',
        },
        body,
      })
    );
    assert.equal(badSigRes.status, 401);
  });

  it('verifies valid signature for url_verification and interactive block_actions', async () => {
    const fetchMock = mock.fn(async () => new Response('ok', { status: 200 }));
    globalThis.fetch = fetchMock;
    const secret = 'test-signing-secret';
    const { service } = makeApprovalService(['approval-1']);
    const handler = new SlackWebhookHandler({
      ...service.env,
      SLACK_SIGNING_SECRET: secret,
      SLACK_CHANNEL_ID: 'C12345',
    });
    const now = String(Math.floor(Date.now() / 1000));

    const challengeBody = JSON.stringify({ type: 'url_verification', challenge: 'challenge-xyz' });
    const challengeSig = await signSlackRequest(secret, now, challengeBody);
    const challengeRes = await handler.handleWebhook(
      new Request('https://resume.jclee.me/job/webhooks/slack', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Slack-Request-Timestamp': now,
          'X-Slack-Signature': challengeSig,
        },
        body: challengeBody,
      })
    );
    assert.equal(challengeRes.status, 200);
    assert.deepEqual(await challengeRes.json(), { challenge: 'challenge-xyz' });

    const formBody = new URLSearchParams({
      payload: JSON.stringify({
        type: 'block_actions',
        channel: { id: 'C12345' },
        response_url: 'https://hooks.slack.com/actions/placeholder/test',
        actions: [{ action_id: 'reject_application', value: 'approval-1' }],
      }),
    }).toString();
    const formSig = await signSlackRequest(secret, now, formBody);
    const actionRes = await handler.handleWebhook(
      new Request('https://resume.jclee.me/job/webhooks/slack', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-Slack-Request-Timestamp': now,
          'X-Slack-Signature': formSig,
        },
        body: formBody,
      })
    );
    assert.equal(actionRes.status, 200);
    const actionJson = await actionRes.json();
    assert.equal(actionJson.ok, true);
    assert.equal(actionJson.result.handled, true);
    assert.equal(actionJson.result.action, 'reject');
  });

  it('rejects requests from unauthorized Slack channels with 403', async () => {
    const secret = 'test-signing-secret';
    const handler = new SlackWebhookHandler({
      SLACK_SIGNING_SECRET: secret,
      SLACK_CHANNEL_ID: 'C_ALLOWED',
    });
    const now = String(Math.floor(Date.now() / 1000));
    const formBody = new URLSearchParams({
      command: '/status',
      channel_id: 'C_OTHER',
    }).toString();
    const sig = await signSlackRequest(secret, now, formBody);
    const res = await handler.handleWebhook(
      new Request('https://resume.jclee.me/job/webhooks/slack', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-Slack-Request-Timestamp': now,
          'X-Slack-Signature': sig,
        },
        body: formBody,
      })
    );
    assert.equal(res.status, 403);
  });

  it('fails closed with 503 on state-changing payloads when SLACK_CHANNEL_ID is missing, while allowing url_verification', async () => {
    const secret = 'test-signing-secret';
    const handler = new SlackWebhookHandler({ SLACK_SIGNING_SECRET: secret });
    const now = String(Math.floor(Date.now() / 1000));

    const challengeBody = JSON.stringify({ type: 'url_verification', challenge: 'xyz' });
    const challengeRes = await handler.handleWebhook(
      new Request('https://resume.jclee.me/job/api/webhooks/slack', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Slack-Request-Timestamp': now,
          'X-Slack-Signature': await signSlackRequest(secret, now, challengeBody),
        },
        body: challengeBody,
      })
    );
    assert.equal(challengeRes.status, 200);

    const actionBody = new URLSearchParams({
      payload: JSON.stringify({
        type: 'block_actions',
        channel: { id: 'C12345' },
        actions: [{ action_id: 'approve_application', value: 'approval-1' }],
      }),
    }).toString();
    const actionRes = await handler.handleWebhook(
      new Request('https://resume.jclee.me/job/api/webhooks/slack', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-Slack-Request-Timestamp': now,
          'X-Slack-Signature': await signSlackRequest(secret, now, actionBody),
        },
        body: actionBody,
      })
    );
    assert.equal(actionRes.status, 503);
  });

  it('acks within 3s and offloads D1/Slack work to waitUntil when supplied', async () => {
    const fetchMock = mock.fn(async () => new Response('ok', { status: 200 }));
    globalThis.fetch = fetchMock;
    const secret = 'test-signing-secret';
    const { service, writes } = makeApprovalService(['approval-async-1']);
    const handler = new SlackWebhookHandler({
      ...service.env,
      SLACK_SIGNING_SECRET: secret,
      SLACK_CHANNEL_ID: 'C12345',
    });
    const now = String(Math.floor(Date.now() / 1000));
    const formBody = new URLSearchParams({
      payload: JSON.stringify({
        type: 'block_actions',
        channel: { id: 'C12345' },
        response_url: 'https://hooks.slack.com/actions/placeholder/test',
        actions: [{ action_id: 'approve_application', value: 'approval-async-1' }],
      }),
    }).toString();

    const pending = [];
    const res = await handler.handleWebhook(
      new Request('https://resume.jclee.me/job/api/webhooks/slack', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-Slack-Request-Timestamp': now,
          'X-Slack-Signature': await signSlackRequest(secret, now, formBody),
        },
        body: formBody,
      }),
      { waitUntil: (promise) => pending.push(promise) }
    );

    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
    assert.equal(pending.length, 1);
    await Promise.all(pending);
    assert.deepEqual(writes, [{ status: 'approved', id: 'approval-async-1' }]);
  });

  it('verifies Remember SMS MFA via /mfa <code>, starts ResumeSyncWorkflow, and never echoes OTP', async () => {
    const fetchMock = mock.fn(async (url) => {
      if (String(url).includes('/auths/login/mfa')) {
        return Response.json({ code: 'ok', data: { device: { token: 'new-rem-tok' } } });
      }
      return Response.json({ ok: true });
    });
    globalThis.fetch = fetchMock;

    const kv = new Map();
    const encKey = btoa('0123456789abcdef0123456789abcdef');
    const { encrypt } = await import('@resume/shared/crypto');
    const now = Date.now();
    const challengeCipher = await encrypt(
      JSON.stringify({
        verificationToken: 'vt-slack-cmd',
        maskedPhone: '010-57**-**92',
        sentAt: now,
        smsExpiresAt: now + 180_000,
        tokenExpiresAt: now + 1_800_000,
      }),
      { ENCRYPTION_KEY: encKey }
    );
    kv.set('remember:mfa:challenge', challengeCipher);

    const startedWorkflows = [];
    const { service } = makeApprovalService();
    service.env.ENCRYPTION_KEY = encKey;
    service.env.REMEMBER_DEVICE_ID = 'dev-slack';
    service.env.SESSIONS = {
      get: async (key) => kv.get(key) ?? null,
      put: async (key, value) => void kv.set(key, value),
      delete: async (key) => void kv.delete(key),
    };
    service.env.RESUME_SYNC_WORKFLOW = {
      create: async (opts) => {
        startedWorkflows.push(opts);
        return { id: 'wf-rem-mfa-1' };
      },
    };

    await handleSlackCommand(service, 'mfa', ['987654'], {
      response_url: 'https://hooks.slack.com/actions/test/mfa',
    });

    assert.equal(startedWorkflows.length, 1);
    assert.deepEqual(startedWorkflows[0], {
      params: { platforms: ['remember'], dryRun: false, source: 'remember-mfa' },
    });
    assert.ok(kv.has('auth:remember'));
    assert.equal(kv.has('remember:mfa:challenge'), false);

    const replyCall = fetchMock.mock.calls.find((c) =>
      String(c.arguments[0]).includes('hooks.slack.com')
    );
    const replyBody = JSON.parse(replyCall.arguments[1].body);
    assert.match(replyBody.text, /wf-rem-mfa-1/);
    assert.ok(!replyBody.text.includes('987654'));
  });

  it('supports /mfa start and rejects missing or invalid OTP without echoing input', async () => {
    const replies = [];
    globalThis.fetch = mock.fn(async (_url, init) => {
      replies.push(JSON.parse(init.body).text);
      return Response.json({ ok: true });
    });

    const kv = new Map();
    const encKey = btoa('0123456789abcdef0123456789abcdef');
    const { encrypt } = await import('@resume/shared/crypto');
    const now = Date.now();
    kv.set(
      'remember:mfa:challenge',
      await encrypt(
        JSON.stringify({
          verificationToken: 'vt-active',
          maskedPhone: '010-57**-**92',
          sentAt: now,
          smsExpiresAt: now + 180_000,
          tokenExpiresAt: now + 1_800_000,
          attempts: 0,
        }),
        { ENCRYPTION_KEY: encKey }
      )
    );

    const { service } = makeApprovalService();
    service.env.ENCRYPTION_KEY = encKey;
    service.env.REMEMBER_DEVICE_ID = 'dev-slack';
    service.env.SESSIONS = {
      get: async (key) => kv.get(key) ?? null,
      put: async (key, value) => void kv.set(key, value),
      delete: async (key) => void kv.delete(key),
    };

    await handleSlackCommand(service, 'mfa', ['start'], {
      response_url: 'https://hooks.slack.com/actions/test/start',
    });
    assert.match(replies[0], /010-57\*\*-\*\*92/);

    await handleSlackCommand(service, 'mfa', [], {
      response_url: 'https://hooks.slack.com/actions/test/empty',
    });
    assert.match(replies[1], /Usage: \/mfa/);

    await handleSlackCommand(service, 'mfa', ['notdigits'], {
      response_url: 'https://hooks.slack.com/actions/test/bad',
    });
    assert.match(replies[2], /REMEMBER_MFA_INVALID_CODE/);
    assert.ok(!replies[2].includes('notdigits'));
  });

  it('announces Pushbullet auto-completion when /mfa start resolves pending challenge via SMS inbox', async () => {
    const replies = [];
    const futureS = Math.floor(Date.now() / 1000) + 5;
    globalThis.fetch = mock.fn(async (url, init) => {
      const target = String(url);
      if (target.includes('api.pushbullet.com/v2/devices')) {
        return Response.json({ devices: [{ iden: 'd-sl', active: true, has_sms: true }] });
      }
      if (target.includes('api.pushbullet.com/v2/permanents/')) {
        return Response.json({
          encrypted: false,
          threads: [
            {
              id: '1510',
              latest: {
                id: 'sl-1',
                direction: 'incoming',
                timestamp: futureS,
                body: '[Web발신]\n[인증번호: 314159] 리멤버 인증번호를 입력해주세요.',
              },
            },
          ],
        });
      }
      if (target.endsWith('/auths/login/mfa')) {
        return Response.json({ code: 'ok', data: { device: { token: 'slack-pb-tok' } } });
      }
      replies.push(JSON.parse(init.body).text);
      return Response.json({ ok: true });
    });

    const kv = new Map();
    const encKey = btoa('0123456789abcdef0123456789abcdef');
    const { encrypt } = await import('@resume/shared/crypto');
    const now = Date.now();
    kv.set(
      'remember:mfa:challenge',
      await encrypt(
        JSON.stringify({
          verificationToken: 'vt-pb-sl',
          maskedPhone: '010-57**-**92',
          sentAt: now,
          smsExpiresAt: now + 180_000,
          tokenExpiresAt: now + 1_800_000,
          attempts: 0,
          pushbulletBaselineIds: { 'd-sl': [] },
        }),
        { ENCRYPTION_KEY: encKey }
      )
    );

    const { service } = makeApprovalService();
    service.env.ENCRYPTION_KEY = encKey;
    service.env.REMEMBER_DEVICE_ID = 'dev-slack';
    service.env.PUSHBULLET_API_KEY = 'pb-slack-key';
    service.env.SESSIONS = {
      get: async (key) => kv.get(key) ?? null,
      put: async (key, value) => void kv.set(key, value),
      delete: async (key) => void kv.delete(key),
    };

    await handleSlackCommand(service, 'mfa', ['start'], {
      response_url: 'https://hooks.slack.com/actions/test/pb-start',
    });
    assert.match(replies[0], /via Pushbullet MFA/);
  });

  it('bounds /mfa start Pushbullet wait under waitUntil 30s budget and falls back cleanly on encrypted inbox', async () => {
    assert.ok(SLACK_MFA_PUSHBULLET_TIMEOUT_MS <= 20_000);

    const responseReplies = [];
    const channelNotes = [];
    globalThis.fetch = mock.fn(async (url, init) => {
      const target = String(url);
      if (target.includes('api.pushbullet.com/v2/devices')) {
        return Response.json({ devices: [{ iden: 'd-sl2', active: true, has_sms: true }] });
      }
      if (target.includes('api.pushbullet.com/v2/permanents/')) {
        return Response.json({ encrypted: true, threads: [] });
      }
      if (target.endsWith('/auths/login')) {
        return Response.json({
          code: 'ok',
          data: { mfa: { required: true, verification_token: 'vt-sl-fb', expires_in: 1800 } },
        });
      }
      if (target.endsWith('/sessions/mfa/sms')) {
        return Response.json({
          code: 'ok',
          data: { certification: { masked_phone: '010-57**-**92', expires_in: 180 } },
        });
      }
      if (target.includes('hooks.slack.com/actions/test/fb')) {
        responseReplies.push(JSON.parse(init.body).text);
        return Response.json({ ok: true });
      }
      if (target.includes('hooks.slack.com')) {
        channelNotes.push(JSON.parse(init.body).text);
        return Response.json({ ok: true });
      }
      return Response.json({ ok: true });
    });

    const kv = new Map();
    const { service } = makeApprovalService();
    service.env.ENCRYPTION_KEY = btoa('0123456789abcdef0123456789abcdef');
    service.env.REMEMBER_DEVICE_ID = 'dev-slack';
    service.env.REMEMBER_EMAIL = 'me@example.com';
    service.env.REMEMBER_PASSWORD = 'secret';
    service.env.PUSHBULLET_API_KEY = 'pb-slack-key';
    service.env.SLACK_WEBHOOK_URL = 'https://hooks.slack.com/services/T/B/X';
    service.env.SESSIONS = {
      get: async (key) => kv.get(key) ?? null,
      put: async (key, value) => void kv.set(key, value),
      delete: async (key) => void kv.delete(key),
    };

    await handleSlackCommand(service, 'mfa', ['start'], {
      response_url: 'https://hooks.slack.com/actions/test/fb',
    });

    assert.equal(responseReplies.length, 1);
    assert.match(responseReplies[0], /SMS OTP challenge active/);
    assert.equal(channelNotes.length, 1);
    assert.match(channelNotes[0], /PUSHBULLET_ENCRYPTED/);
  });

  it('supports /mfa <code> --no-sync without triggering ResumeSyncWorkflow', async () => {
    const replies = [];
    globalThis.fetch = mock.fn(async (url, init) => {
      const target = String(url);
      if (target.endsWith('/auths/login/mfa')) {
        return Response.json({ code: 'ok', data: { device: { token: 'nosync-tok' } } });
      }
      replies.push(JSON.parse(init.body).text);
      return Response.json({ ok: true });
    });

    const kv = new Map();
    const encKey = btoa('0123456789abcdef0123456789abcdef');
    const { encrypt } = await import('@resume/shared/crypto');
    const now = Date.now();
    kv.set(
      'remember:mfa:challenge',
      await encrypt(
        JSON.stringify({
          verificationToken: 'vt-nosync',
          maskedPhone: null,
          sentAt: now,
          smsExpiresAt: now + 180_000,
          tokenExpiresAt: now + 1_800_000,
          attempts: 0,
        }),
        { ENCRYPTION_KEY: encKey }
      )
    );

    const startedWorkflows = [];
    const { service } = makeApprovalService();
    service.env.ENCRYPTION_KEY = encKey;
    service.env.REMEMBER_DEVICE_ID = 'dev-slack';
    service.env.SESSIONS = {
      get: async (key) => kv.get(key) ?? null,
      put: async (key, value) => void kv.set(key, value),
      delete: async (key) => void kv.delete(key),
    };
    service.env.RESUME_SYNC_WORKFLOW = {
      create: async (opts) => {
        startedWorkflows.push(opts);
        return { id: 'should-not-start' };
      },
    };

    await handleSlackCommand(service, 'mfa', ['654321', '--no-sync'], {
      response_url: 'https://hooks.slack.com/actions/test/nosync',
    });

    assert.equal(startedWorkflows.length, 0);
    assert.ok(kv.has('auth:remember'));
    assert.match(replies[0], /sync skipped/);
  });
});
