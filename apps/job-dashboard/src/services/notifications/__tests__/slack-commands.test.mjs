import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';

import { SlackWebhookHandler } from '../../../handlers/slack-webhook-handler.js';
import { handleSlackCommand, handleSlackInteraction } from '../slack-commands.js';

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
    assert.equal(fetchMock.mock.calls[0].arguments[1].redirect, 'error');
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
});
