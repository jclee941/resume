const { describe, test, expect, beforeAll, beforeEach, afterEach } = require('@jest/globals');

describe('Slack Notification Service', () => {
  let SLACK_MAX_LENGTH;
  let escapeSlackMrkdwn;
  let formatSlackLink;
  let formatSlackText;
  let NotificationService;
  let respondToSlackResponseUrl;
  let sendSlackNotification;
  let mockFetch;
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    ({ SLACK_MAX_LENGTH } =
      await import('../../../apps/job-dashboard/src/services/notifications/constants.js'));
    ({ escapeSlackMrkdwn, formatSlackLink, formatSlackText } =
      await import('../../../apps/job-dashboard/src/services/notifications/formatters.js'));
    ({ respondToSlackResponseUrl } =
      await import('../../../apps/job-dashboard/src/services/notifications/delivery.js'));
    ({ NotificationService, sendSlackNotification } =
      await import('../../../apps/job-dashboard/src/services/notifications.js'));
  });

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockFetch = jest.fn();
    globalThis.fetch = mockFetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    jest.restoreAllMocks();
  });

  const makeEnv = (extra = {}) => ({
    SESSIONS: {
      get: jest.fn(async () => null),
      put: jest.fn(async () => {}),
    },
    JOB_DB: {
      prepare: jest.fn(() => ({
        bind: jest.fn(() => ({ run: jest.fn(async () => ({})), all: jest.fn(async () => ({})) })),
      })),
    },
    ...extra,
  });

  describe('escapeSlackMrkdwn', () => {
    test('escapes ampersands and angle brackets without converting quotes', () => {
      expect(escapeSlackMrkdwn('a & b <script>"x"</script>')).toBe(
        'a &amp; b &lt;script&gt;"x"&lt;/script&gt;'
      );
    });

    test('handles null, undefined, and empty strings', () => {
      expect(escapeSlackMrkdwn(null)).toBe('');
      expect(escapeSlackMrkdwn(undefined)).toBe('');
      expect(escapeSlackMrkdwn('')).toBe('');
    });
  });

  describe('formatSlackLink', () => {
    test('encodes pipes in URLs and escapes &, <, > in URL and label', () => {
      expect(formatSlackLink('https://example.com/a|b?x=1&y=2', 'View & <Apply>')).toBe(
        '<https://example.com/a%7Cb?x=1&amp;y=2|View &amp; &lt;Apply&gt;>'
      );
    });

    test('strips unsafe schemes such as javascript: and returns escaped label only', () => {
      expect(formatSlackLink('javascript:alert(1)', 'Click & <Here>')).toBe(
        'Click &amp; &lt;Here&gt;'
      );
      expect(formatSlackLink('not-a-url', 'Plain')).toBe('Plain');
    });
  });

  describe('formatSlackText', () => {
    test('handles strings, text objects, arbitrary objects, null, and undefined', () => {
      expect(formatSlackText('Hello World')).toBe('Hello World');
      expect(formatSlackText({ text: 'From object' })).toBe('From object');
      expect(formatSlackText({ key: 'value' })).toContain('"key": "value"');
      expect(formatSlackText(null)).toBe('');
      expect(formatSlackText(undefined)).toBe('');
    });

    test('converts legacy Telegram HTML tags into Slack mrkdwn without double-escaping', () => {
      const legacy =
        '<b>Tom &amp; Jerry</b> <i>Role</i> <code>ID-1</code> ' +
        '<a href="https://example.com/jobs?a=1&amp;b=2">Apply &quot;Now&quot;</a>';
      expect(formatSlackText(legacy)).toBe(
        '*Tom &amp; Jerry* _Role_ `ID-1` <https://example.com/jobs?a=1&amp;b=2|Apply "Now">'
      );
    });

    test('preserves valid Slack tokens while escaping raw HTML and standalone ampersands', () => {
      const input = 'Check <https://example.com/1|Link> & <#C123> <script>alert(1)</script>';
      expect(formatSlackText(input)).toBe(
        'Check <https://example.com/1|Link> &amp; <#C123> &lt;script&gt;alert(1)&lt;/script&gt;'
      );
    });

    test('does not double-escape pre-escaped Slack entities', () => {
      expect(formatSlackText('*A &amp; B* &lt;tag&gt;')).toBe('*A &amp; B* &lt;tag&gt;');
    });

    test('truncates messages over SLACK_MAX_LENGTH', () => {
      const result = formatSlackText('x'.repeat(5000));
      expect(result.length).toBeLessThanOrEqual(SLACK_MAX_LENGTH);
      expect(result).toContain('[...truncated]');
    });
  });

  describe('sendSlackNotification', () => {
    test('returns not_configured when Slack credentials are absent or Bot API lacks channel', async () => {
      expect(await sendSlackNotification(makeEnv(), 'test')).toEqual({
        sent: false,
        reason: 'not_configured',
      });
      expect(
        await sendSlackNotification(makeEnv({ SLACK_BOT_TOKEN: 'fake-bot-tok' }), 'test')
      ).toEqual({
        sent: false,
        reason: 'not_configured',
      });
    });

    test('returns invalid_config for non-https or malformed SLACK_WEBHOOK_URL', async () => {
      expect(
        await sendSlackNotification(
          makeEnv({ SLACK_WEBHOOK_URL: 'http://hooks.slack.com/test' }),
          'hi'
        )
      ).toEqual({
        sent: false,
        reason: 'invalid_config',
        error: 'Invalid SLACK_WEBHOOK_URL',
      });
      expect(
        await sendSlackNotification(makeEnv({ SLACK_WEBHOOK_URL: 'not-a-url' }), 'hi')
      ).toEqual({
        sent: false,
        reason: 'invalid_config',
        error: 'Invalid SLACK_WEBHOOK_URL',
      });
    });

    test('prefers Bot API chat.postMessage when SLACK_BOT_TOKEN and SLACK_CHANNEL_ID are set', async () => {
      mockFetch.mockResolvedValueOnce(
        Response.json({ ok: true, ts: '1700000000.000100', channel: 'C123' })
      );

      const env = makeEnv({
        SLACK_BOT_TOKEN: 'fake-slack-bot-token',
        SLACK_CHANNEL_ID: 'C123',
        SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/placeholder/test/webhook',
      });
      const result = await sendSlackNotification(env, {
        text: '*Hello*',
        blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '*Hello*' } }],
      });

      expect(result).toEqual({
        sent: true,
        messageId: '1700000000.000100',
        channel: 'C123',
        attempts: 1,
      });
      expect(mockFetch).toHaveBeenCalledWith(
        'https://slack.com/api/chat.postMessage',
        expect.objectContaining({
          method: 'POST',
          redirect: 'manual',
          headers: expect.objectContaining({
            Authorization: 'Bearer fake-slack-bot-token',
          }),
        })
      );
      const body = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(body).toMatchObject({
        channel: 'C123',
        text: '*Hello*',
        unfurl_links: false,
        unfurl_media: false,
      });
      expect(body.blocks).toHaveLength(1);
    });

    test('fails immediately without retrying on non-retryable Slack HTTP 200 ok:false API error', async () => {
      mockFetch.mockResolvedValueOnce(Response.json({ ok: false, error: 'channel_not_found' }));

      const env = makeEnv({
        SLACK_BOT_TOKEN: 'fake-slack-bot-token',
        SLACK_CHANNEL_ID: 'C404',
      });
      const result = await sendSlackNotification(env, 'test');

      expect(result).toEqual({
        sent: false,
        reason: 'api_error',
        error: 'channel_not_found',
        attempts: 1,
      });
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    test('retries transient Slack HTTP 429 and honors Retry-After delay', async () => {
      const origSetTimeout = globalThis.setTimeout;
      jest.spyOn(globalThis, 'setTimeout').mockImplementation((fn, ms, ...args) => {
        if (typeof ms === 'number' && ms < 10_000) {
          queueMicrotask(() => fn(...args));
          return 0;
        }
        return origSetTimeout(fn, ms, ...args);
      });

      mockFetch
        .mockResolvedValueOnce(Response.json({ ok: false, error: 'rate_limited' }))
        .mockResolvedValueOnce(
          Response.json({ ok: true, ts: '1700000001.000100', channel: 'C123' })
        );

      const service = new NotificationService(
        makeEnv({ SLACK_BOT_TOKEN: 'fake-slack-bot-token', SLACK_CHANNEL_ID: 'C123' })
      );
      const result = await service.sendSlackNotification('Hello');

      expect(result).toEqual({
        sent: true,
        messageId: '1700000001.000100',
        channel: 'C123',
        attempts: 2,
      });
    });

    test('defers immediately with full Retry-After waitTime when Retry-After exceeds inline cap', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response('ratelimited', { status: 429, headers: { 'Retry-After': '45' } })
      );

      const env = makeEnv({ SLACK_BOT_TOKEN: 'fake-slack-bot-token', SLACK_CHANNEL_ID: 'C123' });
      const result = await sendSlackNotification(env, 'Hello');

      expect(result).toMatchObject({
        sent: false,
        reason: 'rate_limited',
        status: 429,
        waitTime: 45000,
        attempts: 1,
      });
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    test('sends Incoming Webhook request and accepts plain-text "ok" or JSON ok:true', async () => {
      mockFetch
        .mockResolvedValueOnce(new Response('ok', { status: 200 }))
        .mockResolvedValueOnce(Response.json({ ok: true }));

      const env = makeEnv({
        SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/placeholder/test/webhook',
      });
      const first = await sendSlackNotification(env, 'Hello Webhook');
      const second = await sendSlackNotification(env, 'Hello JSON');

      expect(first).toEqual({ sent: true, attempts: 1 });
      expect(second).toEqual({ sent: true, attempts: 1 });
      expect(mockFetch).toHaveBeenCalledWith(
        'https://hooks.slack.com/services/placeholder/test/webhook',
        expect.objectContaining({ method: 'POST', redirect: 'manual' })
      );
      expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({ text: 'Hello Webhook' });
    });

    test.each([
      ['invalid_payload', 200],
      ['{}', 200],
      ['{', 200],
      ['', 200],
      ['ok ', 200],
      [' ok ', 200],
      ['\nok\n', 200],
      ['OK', 200],
      ['ok', 201],
      ['{"ok":true}', 202],
    ])(
      'rejects Incoming Webhook body %j with HTTP %d instead of marking sent',
      async (bodyText, status) => {
        mockFetch.mockResolvedValueOnce(new Response(bodyText, { status }));
        const env = makeEnv({
          SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/placeholder/test/webhook',
        });

        const result = await sendSlackNotification(env, 'Hello');

        expect(result.sent).toBe(false);
        expect(result.attempts).toBe(1);
      }
    );

    test('respondToSlackResponseUrl enforces exact HTTP 200 and strict "ok" or { ok: true } body', async () => {
      mockFetch
        .mockResolvedValueOnce(new Response('ok', { status: 200 }))
        .mockResolvedValueOnce(Response.json({ ok: true }))
        .mockResolvedValueOnce(new Response(' ok ', { status: 200 }))
        .mockResolvedValueOnce(new Response('ok', { status: 201 }));

      const url = 'https://hooks.slack.com/actions/placeholder/test';
      expect(await respondToSlackResponseUrl(url, { text: '1' })).toEqual({ sent: true });
      expect(await respondToSlackResponseUrl(url, { text: '2' })).toEqual({ sent: true });
      expect(await respondToSlackResponseUrl(url, { text: '3' })).toMatchObject({
        sent: false,
        reason: 'api_error',
      });
      expect(await respondToSlackResponseUrl(url, { text: '4' })).toMatchObject({
        sent: false,
        reason: 'http_error',
        status: 201,
      });
    });

    test('loads KV preferences in notify(), respects disabled events, and normalizes legacy telegram channels', async () => {
      mockFetch.mockResolvedValueOnce(
        Response.json({ ok: true, ts: '1700000002.000100', channel: 'C123' })
      );
      const env = makeEnv({
        SLACK_BOT_TOKEN: 'fake-slack-bot-token',
        SLACK_CHANNEL_ID: 'C123',
        SESSIONS: {
          get: jest.fn(async (key) =>
            key === 'config:notification:preferences'
              ? {
                  daily_summary: { enabled: false, channels: ['telegram'] },
                  application_success: { enabled: true, channels: ['telegram'] },
                }
              : null
          ),
          put: jest.fn(async () => {}),
        },
      });
      const service = new NotificationService(env);

      const disabled = await service.notify('daily_summary', { text: 'summary' });
      expect(disabled).toEqual({ sent: false, reason: 'disabled' });
      expect(mockFetch).not.toHaveBeenCalled();

      const delivered = await service.notify('application_success', { text: 'applied' });
      expect(delivered).toMatchObject({
        sent: true,
        status: 'success',
        results: { slack: { sent: true, channel: 'C123' } },
      });
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    test('retries KV preference load after transient read failure and preserves other disabled events on updatePreferences', async () => {
      jest.spyOn(console, 'error').mockImplementation(() => {});
      let storedPrefs = {
        approval_required: { enabled: false, channels: ['slack'] },
      };
      let prefReadFailures = 1;
      const kvGet = jest.fn(async (key) => {
        if (key !== 'config:notification:preferences') return null;
        if (prefReadFailures > 0) {
          prefReadFailures -= 1;
          throw new Error('KV transient outage');
        }
        return storedPrefs;
      });
      const kvPut = jest.fn(async (key, raw) => {
        if (key === 'config:notification:preferences') {
          storedPrefs = JSON.parse(raw);
        }
      });
      const prefReads = () =>
        kvGet.mock.calls.filter(([key]) => key === 'config:notification:preferences').length;
      mockFetch.mockResolvedValue(
        Response.json({ ok: true, ts: '1700000003.000100', channel: 'C123' })
      );

      const env = makeEnv({
        SLACK_BOT_TOKEN: 'fake-slack-bot-token',
        SLACK_CHANNEL_ID: 'C123',
        SESSIONS: { get: kvGet, put: kvPut },
      });
      const firstService = new NotificationService(env);

      const firstAttempt = await firstService.notify('approval_required', { text: 'fallback' });
      expect(firstAttempt.sent).toBe(true);
      expect(prefReads()).toBe(1);

      const secondAttempt = await firstService.notify('approval_required', { text: 'suppressed' });
      expect(secondAttempt).toEqual({ sent: false, reason: 'disabled' });
      expect(prefReads()).toBe(2);
      expect(mockFetch).toHaveBeenCalledTimes(1);

      const writerService = new NotificationService(env);
      const updateResult = await writerService.updatePreferences('daily_summary', {
        enabled: true,
        channels: ['telegram'],
      });
      expect(updateResult).toEqual({ success: true });
      expect(storedPrefs.approval_required).toEqual({ enabled: false, channels: ['slack'] });
      expect(storedPrefs.daily_summary).toEqual({ enabled: true, channels: ['slack'] });

      const failingKvService = new NotificationService(
        makeEnv({
          SESSIONS: {
            get: jest.fn(async () => {
              throw new Error('KV offline');
            }),
            put: kvPut,
          },
        })
      );
      expect(await failingKvService.updatePreferences('daily_summary', { enabled: false })).toEqual(
        { success: false, reason: 'preferences_load_failed' }
      );
    });

    test('handles HTTP errors, network failures, and AbortError timeouts', async () => {
      mockFetch.mockResolvedValueOnce(new Response('Forbidden', { status: 403 }));
      const env = makeEnv({
        SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/placeholder/test/webhook',
      });
      expect(await sendSlackNotification(env, 'test')).toMatchObject({
        sent: false,
        reason: 'http_error',
        status: 403,
      });

      const origSetTimeout = globalThis.setTimeout;
      jest.spyOn(globalThis, 'setTimeout').mockImplementation((fn, ms, ...args) => {
        if (typeof ms === 'number' && ms < 10_000) {
          queueMicrotask(() => fn(...args));
          return 0;
        }
        return origSetTimeout(fn, ms, ...args);
      });

      const netErr = Object.assign(new Error('Network failure'), { code: 'ECONNRESET' });
      mockFetch.mockRejectedValue(netErr);
      expect(await sendSlackNotification(env, 'test')).toMatchObject({
        sent: false,
        reason: 'fetch_error',
      });

      const abortErr = Object.assign(new Error('The operation was aborted'), {
        name: 'AbortError',
      });
      mockFetch.mockRejectedValue(abortErr);
      expect(await sendSlackNotification(env, 'test')).toMatchObject({
        sent: false,
        reason: 'timeout',
      });
    });
  });
});
