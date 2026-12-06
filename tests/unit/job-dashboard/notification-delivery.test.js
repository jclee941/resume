const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');

describe('notification queue delivery', () => {
  let consumer;
  let database;
  let env;
  let fetchMock;
  const realFetch = globalThis.fetch;
  const now = Date.parse('2026-11-10T12:00:00Z');
  const message = (type = 'slack', postingId) => ({
    id: 'queue-delivery',
    body: {
      id: postingId ? `public-job:${postingId}` : 'generic-notification',
      type,
      priority: 'normal',
      payload: {
        text: '*Engineer &amp; Developer*',
        ...(postingId ? { postingId } : {}),
        job: { position: 'Engineer', company: 'Example', source: 'wanted' },
        matchScore: 80,
        requestId: 'approval-1',
      },
      createdAt: now - 10000,
    },
    attempts: 1,
    ack: jest.fn(),
    retry: jest.fn(),
  });
  const deliver = (...messages) => consumer.queue({ queue: 'notifications', messages }, env);
  const receipt = (id = 'public-job:posting-1') =>
    database.prepare('SELECT * FROM notification_history WHERE id = ?').get(id);

  beforeAll(async () => {
    ({ default: consumer } =
      await import('../../../apps/job-dashboard/src/queues/notification-consumer.js'));
  });

  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(now);
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    database = new DatabaseSync(':memory:');
    database.exec(readFileSync(join(__dirname, '../../../apps/job-dashboard/schema.sql'), 'utf8'));
    const kv = new Map();
    env = {
      SLACK_BOT_TOKEN: 'fake-slack-bot-token',
      SLACK_CHANNEL_ID: 'C1',
      SESSIONS: {
        get: jest.fn(async (key) => kv.get(key) || null),
        put: jest.fn(async (key, value) => kv.set(key, JSON.parse(value))),
      },
      JOB_DB: {
        prepare: jest.fn((sql) => ({
          bind: (...values) => ({
            first: async () => database.prepare(sql).get(...values) || null,
            run: async () => ({ meta: database.prepare(sql).run(...values) }),
          }),
        })),
      },
    };
    fetchMock = jest.fn(async () =>
      Response.json({ ok: true, ts: '1700000000.000042', channel: 'C1' })
    );
    globalThis.fetch = fetchMock;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    database.close();
    jest.restoreAllMocks();
  });

  test.each(['slack', 'telegram', 'approval'])(
    '%s retries an unconfigured delivery',
    async (type) => {
      delete env.SLACK_BOT_TOKEN;
      delete env.SLACK_CHANNEL_ID;
      delete env.SLACK_WEBHOOK_URL;
      const msg = message(type);
      expect(await deliver(msg)).toEqual({ processed: 0, failed: 1, retries: 1 });
      expect(msg.ack).not.toHaveBeenCalled();
      expect(msg.retry).toHaveBeenCalledWith();
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  test.each(['slack', 'approval'])('%s preserves rate-limit delay in seconds', async (type) => {
    env.SESSIONS.get.mockResolvedValue({ tokens: 0.5, lastRefill: now });
    const msg = message(type);
    expect(await deliver(msg)).toEqual({ processed: 0, failed: 1, retries: 1 });
    expect(msg.ack).not.toHaveBeenCalled();
    expect(msg.retry).toHaveBeenCalledWith({ delaySeconds: 2 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test.each(['slack', 'approval'])('%s retries a rejected Slack delivery', async (type) => {
    fetchMock.mockResolvedValue(new Response('Forbidden', { status: 403 }));
    const msg = message(type);
    expect(await deliver(msg)).toEqual({ processed: 0, failed: 1, retries: 1 });
    expect(msg.ack).not.toHaveBeenCalled();
    expect(msg.retry).toHaveBeenCalledTimes(1);
  });

  test('retries when Slack Web API returns HTTP 200 with ok:false', async () => {
    fetchMock.mockResolvedValue(Response.json({ ok: false, error: 'channel_not_found' }));
    const msg = message('slack', 'posting-1');
    expect(await deliver(msg)).toEqual({ processed: 0, failed: 1, retries: 1 });
    expect(receipt().status).toBe('failed');
    expect(JSON.parse(receipt().results).slack).toMatchObject({
      sent: false,
      reason: 'api_error',
      error: 'channel_not_found',
    });
    expect(msg.ack).not.toHaveBeenCalled();
    expect(msg.retry).toHaveBeenCalledTimes(1);
  });

  test('delivers via Incoming Webhook when SLACK_WEBHOOK_URL is configured without Bot API', async () => {
    delete env.SLACK_BOT_TOKEN;
    delete env.SLACK_CHANNEL_ID;
    env.SLACK_WEBHOOK_URL = 'https://hooks.slack.com/services/placeholder/test/webhook';
    fetchMock.mockResolvedValueOnce(new Response('ok', { status: 200 }));

    const msg = message('slack');
    expect(await deliver(msg)).toEqual({ processed: 1, failed: 0, retries: 0 });
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://hooks.slack.com/services/placeholder/test/webhook'
    );
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      text: '*Engineer &amp; Developer*',
    });
    expect(msg.ack).toHaveBeenCalledTimes(1);
  });

  test('delivers legacy in-flight telegram queue messages via Slack during rollout', async () => {
    const msg = message('telegram');
    msg.body.payload.text = '<b>Legacy Title</b>';
    expect(await deliver(msg)).toEqual({ processed: 1, failed: 0, retries: 0 });
    expect(fetchMock.mock.calls[0][0]).toBe('https://slack.com/api/chat.postMessage');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      channel: 'C1',
      text: '*Legacy Title*',
    });
    expect(msg.ack).toHaveBeenCalledTimes(1);
  });

  test('acknowledges disabled approval notifications without retrying', async () => {
    await env.SESSIONS.put(
      'config:notification:preferences',
      JSON.stringify({ approval_required: { enabled: false, channels: ['slack'] } })
    );
    const msg = message('approval');

    expect(await deliver(msg)).toEqual({ processed: 1, failed: 0, retries: 0 });
    expect(msg.ack).toHaveBeenCalledTimes(1);
    expect(msg.retry).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('sends approval messages with Block Kit interactive buttons', async () => {
    const msg = message('approval');
    expect(await deliver(msg)).toEqual({ processed: 1, failed: 0, retries: 0 });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.channel).toBe('C1');
    expect(body.blocks).toHaveLength(2);
    expect(body.blocks[1].type).toBe('actions');
    expect(body.blocks[1].elements.map((el) => el.action_id)).toEqual([
      'approve_application',
      'reject_application',
      'view_application',
    ]);
    expect(msg.ack).toHaveBeenCalledTimes(1);
  });

  test('stores the stable posting receipt with actual delivery results before ACK', async () => {
    const msg = message('slack', 'posting-1');
    msg.ack.mockImplementation(() => expect(receipt().status).toBe('success'));
    const startedAt = new Date().toISOString();
    expect(await deliver(msg)).toEqual({ processed: 1, failed: 0, retries: 0 });
    expect(receipt()).toMatchObject({
      id: 'public-job:posting-1',
      event_type: 'public_job',
      data: JSON.stringify({ postingId: 'posting-1' }),
      channels: '["slack"]',
      status: 'success',
      results: JSON.stringify({
        slack: {
          sent: true,
          messageId: '1700000000.000042',
          channel: 'C1',
          attempts: 1,
        },
      }),
    });
    expect(receipt().timestamp >= startedAt).toBe(true);
    expect(receipt().timestamp <= new Date().toISOString()).toBe(true);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      channel: 'C1',
      text: msg.body.payload.text,
      unfurl_links: false,
      unfurl_media: false,
    });
    expect(msg.ack).toHaveBeenCalledTimes(1);
  });

  test('a successful stable receipt suppresses duplicate Slack delivery', async () => {
    const first = message('slack', 'posting-1');
    await deliver(first);
    const duplicate = message('slack', 'posting-1');
    expect(await deliver(duplicate)).toEqual({ processed: 1, failed: 0, retries: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(duplicate.ack).toHaveBeenCalledTimes(1);
    expect(duplicate.retry).not.toHaveBeenCalled();
  });

  test('a failed posting delivery records failure and can later become successful', async () => {
    fetchMock.mockResolvedValueOnce(new Response('Forbidden', { status: 403 }));
    const failed = message('slack', 'posting-1');
    expect(await deliver(failed)).toEqual({ processed: 0, failed: 1, retries: 1 });
    expect(receipt().status).toBe('failed');
    expect(JSON.parse(receipt().results).slack).toMatchObject({ sent: false, status: 403 });
    expect(failed.ack).not.toHaveBeenCalled();
    const retry = message('slack', 'posting-1');
    expect(await deliver(retry)).toEqual({ processed: 1, failed: 0, retries: 0 });
    expect(receipt().status).toBe('success');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(retry.ack).toHaveBeenCalledTimes(1);
  });

  test('receipt write errors retry rather than acknowledging unrecorded delivery', async () => {
    env.JOB_DB.prepare.mockImplementation((sql) => ({
      bind: () => ({
        first: async () => null,
        run: async () => {
          throw new Error(`D1 unavailable: ${sql.split(' ')[0]}`);
        },
      }),
    }));
    const msg = message('slack', 'posting-1');
    expect(await deliver(msg)).toEqual({ processed: 0, failed: 1, retries: 1 });
    expect(msg.ack).not.toHaveBeenCalled();
    expect(msg.retry).toHaveBeenCalledTimes(1);
  });

  test('generic Slack delivery stays independent of posting history', async () => {
    const msg = message();
    expect(await deliver(msg)).toEqual({ processed: 1, failed: 0, retries: 0 });
    expect(env.JOB_DB.prepare).not.toHaveBeenCalled();
    expect(msg.ack).toHaveBeenCalledTimes(1);
  });

  test('retries a Slack AbortError timeout and succeeds on retry', async () => {
    const origSetTimeout = globalThis.setTimeout;
    jest.spyOn(globalThis, 'setTimeout').mockImplementation((fn, ms, ...args) => {
      if (typeof ms === 'number' && ms < 10_000) {
        queueMicrotask(() => fn(...args));
        return 0;
      }
      return origSetTimeout(fn, ms, ...args);
    });
    const abortError = Object.assign(new Error('The operation was aborted'), {
      name: 'AbortError',
    });
    fetchMock
      .mockRejectedValueOnce(abortError)
      .mockResolvedValueOnce(Response.json({ ok: true, ts: '1700000000.000099', channel: 'C1' }));

    const msg = message('slack');
    expect(await deliver(msg)).toEqual({ processed: 1, failed: 0, retries: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(msg.ack).toHaveBeenCalledTimes(1);
    expect(msg.retry).not.toHaveBeenCalled();
  });

  test('retries Slack approval delivery without re-sending an already delivered automation webhook', async () => {
    env.AUTOMATION_WEBHOOK_URL = 'https://automation.example.com/hook';
    let slackCalls = 0;
    let webhookCalls = 0;
    fetchMock.mockImplementation(async (url) => {
      if (String(url).includes('automation.example.com')) {
        webhookCalls += 1;
        return new Response('ok', { status: 200 });
      }
      slackCalls += 1;
      if (slackCalls <= 2) {
        return new Response('ratelimited', { status: 429, headers: { 'Retry-After': '45' } });
      }
      return Response.json({ ok: true, ts: '1700000000.000123', channel: 'C1' });
    });

    const first = message('approval');
    expect(await deliver(first)).toEqual({ processed: 0, failed: 1, retries: 1 });
    expect(first.retry).toHaveBeenCalledWith({ delaySeconds: 45 });

    const second = message('approval');
    expect(await deliver(second)).toEqual({ processed: 0, failed: 1, retries: 1 });
    expect(second.retry).toHaveBeenCalledWith({ delaySeconds: 45 });

    const third = message('approval');
    expect(await deliver(third)).toEqual({ processed: 1, failed: 0, retries: 0 });
    expect(third.ack).toHaveBeenCalledTimes(1);
    expect(webhookCalls).toBe(1);
    expect(slackCalls).toBe(3);
  });

  test('acknowledges webhook-only approval notification under default both preference when Slack is unconfigured', async () => {
    delete env.SLACK_BOT_TOKEN;
    delete env.SLACK_CHANNEL_ID;
    delete env.SLACK_WEBHOOK_URL;
    env.AUTOMATION_WEBHOOK_URL = 'https://automation.example.com/hook';
    let webhookCalls = 0;
    fetchMock.mockImplementation(async (url) => {
      if (String(url).includes('automation.example.com')) {
        webhookCalls += 1;
        return new Response('ok', { status: 200 });
      }
      throw new Error(`Unexpected fetch to ${url}`);
    });

    const msg = message('approval');
    expect(await deliver(msg)).toEqual({ processed: 1, failed: 0, retries: 0 });
    expect(msg.ack).toHaveBeenCalledTimes(1);
    expect(msg.retry).not.toHaveBeenCalled();
    expect(webhookCalls).toBe(1);
  });

  test('retries failed automation webhook on approval message without duplicating already delivered Slack message', async () => {
    env.AUTOMATION_WEBHOOK_URL = 'https://automation.example.com/hook';
    let slackCalls = 0;
    let webhookCalls = 0;
    fetchMock.mockImplementation(async (url) => {
      if (String(url).includes('automation.example.com')) {
        webhookCalls += 1;
        return webhookCalls === 1
          ? new Response('Unavailable', { status: 503 })
          : new Response('ok', { status: 200 });
      }
      slackCalls += 1;
      return Response.json({ ok: true, ts: '1700000000.000124', channel: 'C1' });
    });

    const first = message('approval');
    expect(await deliver(first)).toEqual({ processed: 0, failed: 1, retries: 1 });
    expect(first.ack).not.toHaveBeenCalled();
    expect(first.retry).toHaveBeenCalledTimes(1);

    const second = message('approval');
    expect(await deliver(second)).toEqual({ processed: 1, failed: 0, retries: 0 });
    expect(second.ack).toHaveBeenCalledTimes(1);
    expect(slackCalls).toBe(1);
    expect(webhookCalls).toBe(2);

    const redelivered = message('approval');
    expect(await deliver(redelivered)).toEqual({ processed: 1, failed: 0, retries: 0 });
    expect(redelivered.ack).toHaveBeenCalledTimes(1);
    expect(slackCalls).toBe(1);
    expect(webhookCalls).toBe(2);
  });

  test('skips Slack on retry even after automation webhook config is removed before replay', async () => {
    env.AUTOMATION_WEBHOOK_URL = 'https://automation.example.com/hook';
    let slackCalls = 0;
    let webhookCalls = 0;
    fetchMock.mockImplementation(async (url) => {
      if (String(url).includes('automation.example.com')) {
        webhookCalls += 1;
        return new Response('Unavailable', { status: 503 });
      }
      slackCalls += 1;
      return Response.json({ ok: true, ts: '1700000000.000125', channel: 'C1' });
    });

    const first = message('approval');
    expect(await deliver(first)).toEqual({ processed: 0, failed: 1, retries: 1 });
    expect(slackCalls).toBe(1);
    expect(webhookCalls).toBe(1);

    delete env.AUTOMATION_WEBHOOK_URL;
    const second = message('approval');
    expect(await deliver(second)).toEqual({ processed: 1, failed: 0, retries: 0 });
    expect(second.ack).toHaveBeenCalledTimes(1);
    expect(slackCalls).toBe(1);
  });
});
