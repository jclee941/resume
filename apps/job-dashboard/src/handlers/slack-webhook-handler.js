import { NotificationService } from '../services/notifications.js';

const SLACK_SIGNATURE_MAX_AGE_SECONDS = 300;

/**
 * @typedef {{
 *   SLACK_WEBHOOK_URL?: string;
 *   SLACK_BOT_TOKEN?: string;
 *   SLACK_CHANNEL_ID?: string;
 *   SLACK_SIGNING_SECRET?: string;
 *   [key: string]: unknown;
 * } & import('../services/notifications.js').NotificationEnv} SlackEnv
 */

/**
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function constantTimeCompare(a, b) {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return mismatch === 0;
}

/**
 * @param {string} secret
 * @param {string} baseString
 * @returns {Promise<string>}
 */
async function computeSlackSignature(secret, baseString) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(baseString));
  const hex = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `v0=${hex}`;
}

/**
 * @param {unknown} data
 * @param {number} [status]
 * @returns {Response}
 */
function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export class SlackWebhookHandler {
  /**
   * @param {SlackEnv} env
   */
  constructor(env) {
    this.env = env;
    this.notificationService = new NotificationService(env);
  }

  /**
   * Verify Slack's v0 HMAC-SHA256 request signature within a 5-minute replay window.
   * @param {Request} request
   * @param {string} rawBody
   * @returns {Promise<{ ok: true } | { ok: false; status: number; error: string }>}
   */
  async verifySignature(request, rawBody) {
    const signingSecret = this.env?.SLACK_SIGNING_SECRET;
    if (!signingSecret) {
      return { ok: false, status: 503, error: 'SLACK_SIGNING_SECRET not configured' };
    }

    const signature = request.headers.get('X-Slack-Signature');
    const timestampHeader = request.headers.get('X-Slack-Request-Timestamp');
    if (!signature || !timestampHeader) {
      return { ok: false, status: 401, error: 'Missing Slack signature headers' };
    }

    if (!/^\d+$/.test(timestampHeader)) {
      return { ok: false, status: 401, error: 'Invalid Slack timestamp' };
    }

    const timestamp = Number(timestampHeader);
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSeconds - timestamp) > SLACK_SIGNATURE_MAX_AGE_SECONDS) {
      return { ok: false, status: 401, error: 'Slack request timestamp expired' };
    }

    const expected = await computeSlackSignature(signingSecret, `v0:${timestampHeader}:${rawBody}`);
    if (!constantTimeCompare(signature, expected)) {
      return { ok: false, status: 401, error: 'Invalid Slack signature' };
    }

    return { ok: true };
  }

  /**
   * Fail-closed channel authorization: state-changing actions/commands require an explicit
   * SLACK_CHANNEL_ID binding and a matching incoming channel ID.
   * @param {string | undefined} channelId
   * @returns {{ ok: true } | { ok: false; status: number; error: string }}
   */
  authorizeChannel(channelId) {
    if (!this.env?.SLACK_CHANNEL_ID) {
      return { ok: false, status: 503, error: 'SLACK_CHANNEL_ID not configured' };
    }
    if (!channelId || String(channelId) !== String(this.env.SLACK_CHANNEL_ID)) {
      return { ok: false, status: 403, error: 'Unauthorized channel' };
    }
    return { ok: true };
  }

  /**
   * Handle incoming Slack webhook request (Events API, interactive actions, slash commands).
   * When `options.waitUntil` is supplied (Workers fetch runtime), acks immediately within Slack's
   * 3-second budget after signature, channel, and payload validation.
   * @param {Request} request
   * @param {{ waitUntil?: (promise: Promise<unknown>) => void }} [options]
   * @returns {Promise<Response>}
   */
  async handleWebhook(request, options = {}) {
    try {
      const rawBody = await request.text();
      const sigResult = await this.verifySignature(request, rawBody);
      if (!sigResult.ok) {
        return json({ ok: false, error: sigResult.error }, sigResult.status);
      }

      const contentType = request.headers.get('Content-Type') || '';
      if (
        contentType.includes('application/x-www-form-urlencoded') ||
        rawBody.startsWith('payload=') ||
        /(?:^|&)command=/.test(rawBody)
      ) {
        const params = new URLSearchParams(rawBody);
        const rawPayload = params.get('payload');
        if (rawPayload !== null) {
          /** @type {import('../services/notifications/slack-commands.js').SlackInteractionPayload} */
          let interactive;
          try {
            interactive = JSON.parse(rawPayload);
          } catch {
            return json({ ok: false, error: 'Invalid Slack interactive payload' }, 400);
          }
          const channelAuth = this.authorizeChannel(interactive?.channel?.id);
          if (!channelAuth.ok) {
            return json({ ok: false, error: channelAuth.error }, channelAuth.status);
          }
          if (interactive?.type === 'block_actions') {
            if (typeof options.waitUntil === 'function') {
              options.waitUntil(
                this.notificationService
                  .handleSlackInteraction(interactive)
                  .catch((err) => console.error('[SlackWebhook] Async interaction error:', err))
              );
              return json({ ok: true });
            }
            const result = await this.notificationService.handleSlackInteraction(interactive);
            return json({ ok: true, result });
          }
          return json({ ok: true, ignored: true });
        }

        const command = params.get('command');
        if (command) {
          const channelId = params.get('channel_id') ?? undefined;
          const channelAuth = this.authorizeChannel(channelId);
          if (!channelAuth.ok) {
            return json({ ok: false, error: channelAuth.error }, channelAuth.status);
          }
          const text = params.get('text') || '';
          const args = text.trim() ? text.trim().split(/\s+/) : [];
          const commandPayload = {
            command,
            text,
            channel_id: channelId,
            response_url: params.get('response_url') ?? undefined,
          };
          if (typeof options.waitUntil === 'function') {
            options.waitUntil(
              this.notificationService
                .handleSlackCommand(command, args, commandPayload)
                .catch((err) => console.error('[SlackWebhook] Async command error:', err))
            );
            return json({ ok: true });
          }
          await this.notificationService.handleSlackCommand(command, args, commandPayload);
          return json({ ok: true });
        }

        return json({ ok: true, ignored: true });
      }

      /** @type {{ type?: string; challenge?: string; event?: { text?: string; channel?: string; bot_id?: string } }} */
      let body;
      try {
        body = JSON.parse(rawBody);
      } catch {
        return json({ ok: false, error: 'Invalid JSON payload' }, 400);
      }

      if (body?.type === 'url_verification' && typeof body.challenge === 'string') {
        return json({ challenge: body.challenge });
      }

      if (body?.type === 'event_callback' && body.event && !body.event.bot_id) {
        const channelAuth = this.authorizeChannel(body.event.channel);
        if (!channelAuth.ok) {
          return json({ ok: false, error: channelAuth.error }, channelAuth.status);
        }
        const text = (body.event.text || '').trim();
        const match = text.match(/^\/(\w+)(?:\s+(.+))?$/);
        if (match) {
          const [, command, argsStr] = match;
          const args = argsStr ? argsStr.trim().split(/\s+/) : [];
          const commandPayload = {
            command: `/${command}`,
            text: argsStr || '',
            channel_id: body.event.channel,
          };
          if (typeof options.waitUntil === 'function') {
            options.waitUntil(
              this.notificationService
                .handleSlackCommand(command, args, commandPayload)
                .catch((err) => console.error('[SlackWebhook] Async event command error:', err))
            );
            return json({ ok: true });
          }
          await this.notificationService.handleSlackCommand(command, args, commandPayload);
          return json({ ok: true });
        }
      }

      return json({ ok: true, ignored: true });
    } catch (error) {
      console.error('[SlackWebhook] Error:', error);
      return json(
        {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        },
        500
      );
    }
  }
}

export default SlackWebhookHandler;
