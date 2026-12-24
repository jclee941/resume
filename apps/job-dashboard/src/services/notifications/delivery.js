import { MAX_RETRIES, RETRY_DELAYS, SLACK_TIMEOUT_MS, WEBHOOK_TIMEOUT_MS } from './constants.js';
import { formatSlackText, sanitizeData } from './formatters.js';

const INLINE_RETRY_CAP_MS = 10_000;

const RETRYABLE_SLACK_API_ERRORS = new Set([
  'ratelimited',
  'rate_limited',
  'internal_error',
  'service_unavailable',
  'fatal_error',
  'request_timeout',
]);

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * @param {{ name?: string, code?: string }} error
 * @param {number} [status]
 * @returns {boolean}
 */
function isRetryableError(error, status) {
  if (
    error.name === 'TypeError' ||
    error.name === 'AbortError' ||
    error.name === 'TimeoutError' ||
    error.code === 'ECONNRESET' ||
    error.code === 'ETIMEDOUT' ||
    error.code === 'ECONNREFUSED'
  ) {
    return true;
  }

  if (status === 429 || /** @type {number} */ (status) >= 500) {
    return true;
  }

  return false;
}

/**
 * @param {Response} response
 * @returns {number | null}
 */
function parseRetryAfterMs(response) {
  const raw = response.headers?.get?.('Retry-After');
  if (raw == null || raw === '') return null;
  const retryAfterSec = Number(raw);
  if (Number.isFinite(retryAfterSec) && retryAfterSec > 0) {
    return Math.ceil(retryAfterSec * 1000);
  }
  return null;
}

/**
 * @param {unknown} url
 * @returns {url is string}
 */
export function isValidSlackWebhookUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  try {
    return new URL(url.trim()).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * @typedef {Object} RateLimiterLike
 * @property {(key: string | number) => Promise<{ allowed: boolean, remaining: number, resetTime: number }>} checkLimit
 * @property {(key: string | number, count: number) => Promise<unknown>} consume
 */

/**
 * @typedef {Object} DeliveryServiceContext
 * @property {RateLimiterLike} [rateLimiter]
 * @property {string} [slackWebhookUrl]
 * @property {string} [slackBotToken]
 * @property {string} [slackChannelId]
 * @property {string} [automationWebhookUrl]
 */

/**
 * @param {{ slackBotToken?: string, slackChannelId?: string, slackWebhookUrl?: string } | null | undefined} service
 * @returns {boolean}
 */
export function hasSlackConfig(service) {
  return Boolean(
    (service?.slackBotToken && service?.slackChannelId) ||
    isValidSlackWebhookUrl(service?.slackWebhookUrl)
  );
}

/**
 * @param {{ rateLimiter: RateLimiterLike }} service
 * @param {string | number} key
 * @returns {Promise<{ allowed: boolean, remaining: number, resetTime: number }>}
 */
export async function checkRateLimit(service, key) {
  const result = await service.rateLimiter.checkLimit(key);
  return {
    allowed: result.allowed,
    remaining: result.remaining,
    resetTime: result.resetTime,
  };
}

/**
 * @param {{ rateLimiter: RateLimiterLike }} service
 * @param {string | number} key
 * @returns {Promise<void>}
 */
export async function recordMessageSent(service, key) {
  await service.rateLimiter.consume(key, 1);
}

/**
 * @typedef {Object} SlackNotificationOptions
 * @property {string} [text]
 * @property {string} [channel]
 * @property {unknown[]} [blocks]
 * @property {string} [threadTs]
 */

/**
 * @typedef {{
 *   sent: boolean;
 *   reason?: string;
 *   waitTime?: number;
 *   resetTime?: number;
 *   status?: number;
 *   error?: string;
 *   attempts?: number;
 *   messageId?: string | number;
 *   channel?: string;
 * }} SlackDeliveryResult
 */

/**
 * @param {DeliveryServiceContext} service
 * @param {string | { text?: string, blocks?: unknown[], [key: string]: unknown } | null | undefined} data
 * @param {SlackNotificationOptions} [options]
 * @returns {Promise<SlackDeliveryResult>}
 */
export async function sendSlackNotification(service, data, options = {}) {
  const targetChannel = options.channel || service.slackChannelId;
  const useBotApi = Boolean(service.slackBotToken && targetChannel);

  if (!useBotApi && !service.slackWebhookUrl) {
    console.log('[NotificationService] Slack not configured');
    return { sent: false, reason: 'not_configured' };
  }

  /** @type {string} */
  let endpoint;
  if (useBotApi) {
    endpoint = 'https://slack.com/api/chat.postMessage';
  } else if (isValidSlackWebhookUrl(service.slackWebhookUrl)) {
    endpoint = new URL(service.slackWebhookUrl.trim()).toString();
  } else {
    return { sent: false, reason: 'invalid_config', error: 'Invalid SLACK_WEBHOOK_URL' };
  }

  const rateLimitKey = useBotApi ? String(targetChannel) : 'webhook';
  if (service.rateLimiter) {
    const rateCheck = await checkRateLimit(
      /** @type {{ rateLimiter: RateLimiterLike }} */ (service),
      rateLimitKey
    );
    if (!rateCheck.allowed) {
      const waitTime = Math.max(0, (rateCheck.resetTime || Date.now()) - Date.now());
      console.warn(`[NotificationService] Rate limit exceeded. Wait ${waitTime}ms`);
      return { sent: false, reason: 'rate_limited', waitTime, resetTime: rateCheck.resetTime };
    }
  }

  let text;
  if (options.text || typeof data === 'string') {
    text = formatSlackText(options.text || data);
  } else if (data && typeof data === 'object' && typeof data.text === 'string') {
    text = formatSlackText(data.text);
  } else {
    text = formatSlackText(data);
  }

  const blocks =
    options.blocks ||
    (data && typeof data === 'object' && Array.isArray(data.blocks) ? data.blocks : undefined);
  const threadTs =
    options.threadTs ||
    (data && typeof data === 'object' && typeof data.threadTs === 'string'
      ? data.threadTs
      : undefined);

  /** @type {Record<string, unknown>} */
  const body = useBotApi
    ? {
        channel: targetChannel,
        text,
        unfurl_links: false,
        unfurl_media: false,
        ...(threadTs ? { thread_ts: threadTs } : {}),
        ...(Array.isArray(blocks) && blocks.length ? { blocks } : {}),
      }
    : {
        text,
        ...(Array.isArray(blocks) && blocks.length ? { blocks } : {}),
      };

  /** @type {Record<string, string>} */
  const headers = useBotApi
    ? {
        'Content-Type': 'application/json; charset=utf-8',
        Authorization: `Bearer ${service.slackBotToken}`,
      }
    : {
        'Content-Type': 'application/json; charset=utf-8',
      };

  /** @type {Error | null} */
  let lastError = null;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), SLACK_TIMEOUT_MS);

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
        redirect: 'manual',
      });

      clearTimeout(timeoutId);

      if (response.status >= 300 && response.status < 400) {
        return {
          sent: false,
          reason: 'redirect_blocked',
          status: response.status,
          error: 'Unexpected redirect from Slack API',
          attempts: attempt + 1,
        };
      }

      if (response.status !== 200) {
        const errorBody = await response.text();
        const retryAfterMs = response.status === 429 ? parseRetryAfterMs(response) : null;
        if (retryAfterMs != null && retryAfterMs > INLINE_RETRY_CAP_MS) {
          console.warn(
            `[NotificationService] Slack rate-limited for ${retryAfterMs}ms; deferring retry`
          );
          return {
            sent: false,
            reason: 'rate_limited',
            status: response.status,
            error: errorBody,
            waitTime: retryAfterMs,
            attempts: attempt + 1,
          };
        }

        const retryDelayMs = retryAfterMs ?? RETRY_DELAYS[attempt] ?? 0;
        if (attempt < MAX_RETRIES && isRetryableError(new Error(errorBody), response.status)) {
          console.warn(
            `[NotificationService] Slack error ${response.status}, retrying (${attempt + 1}/${MAX_RETRIES})...`
          );
          lastError = new Error(`HTTP ${response.status}: ${errorBody}`);
          await sleep(retryDelayMs);
          continue;
        }

        console.error('[NotificationService] Slack error:', response.status, errorBody);
        return {
          sent: false,
          reason: response.status === 429 ? 'rate_limited' : 'http_error',
          status: response.status,
          error: errorBody,
          ...(retryAfterMs != null ? { waitTime: retryAfterMs } : {}),
          attempts: attempt + 1,
        };
      }

      const rawBody = await response.text();

      if (useBotApi) {
        /** @type {{ ok?: unknown; error?: unknown; ts?: string; channel?: string } | null} */
        let result = null;
        try {
          result = rawBody ? JSON.parse(rawBody) : null;
        } catch {
          result = null;
        }
        if (!result || result.ok !== true) {
          const apiError = typeof result?.error === 'string' ? result.error : 'invalid_json';
          const isRateLimited = apiError === 'ratelimited' || apiError === 'rate_limited';
          const retryAfterMs = isRateLimited ? parseRetryAfterMs(response) : null;
          if (retryAfterMs != null && retryAfterMs > INLINE_RETRY_CAP_MS) {
            return {
              sent: false,
              reason: 'rate_limited',
              error: apiError,
              waitTime: retryAfterMs,
              attempts: attempt + 1,
            };
          }

          if (attempt < MAX_RETRIES && RETRYABLE_SLACK_API_ERRORS.has(apiError)) {
            console.warn(
              `[NotificationService] Slack API error ${apiError}, retrying (${attempt + 1}/${MAX_RETRIES})...`
            );
            lastError = new Error(`Slack API error: ${apiError}`);
            await sleep(retryAfterMs ?? RETRY_DELAYS[attempt] ?? 0);
            continue;
          }
          console.error('[NotificationService] Slack API error:', apiError);
          return {
            sent: false,
            reason: isRateLimited ? 'rate_limited' : 'api_error',
            error: apiError,
            ...(retryAfterMs != null ? { waitTime: retryAfterMs } : {}),
            attempts: attempt + 1,
          };
        }

        if (service.rateLimiter) {
          await recordMessageSent(
            /** @type {{ rateLimiter: RateLimiterLike }} */ (service),
            rateLimitKey
          );
        }
        return {
          sent: true,
          messageId: result.ts,
          channel: result.channel,
          attempts: attempt + 1,
        };
      }

      // Incoming Webhook returns exact plain text "ok" on success; strict JSON checks only allow ok: true.
      if (rawBody === 'ok') {
        if (service.rateLimiter) {
          await recordMessageSent(
            /** @type {{ rateLimiter: RateLimiterLike }} */ (service),
            rateLimitKey
          );
        }
        return { sent: true, attempts: attempt + 1 };
      }

      /** @type {{ ok?: unknown; error?: unknown } | null} */
      let parsed = null;
      try {
        parsed = rawBody ? JSON.parse(rawBody) : null;
      } catch {
        parsed = null;
      }

      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.ok === true) {
        if (service.rateLimiter) {
          await recordMessageSent(
            /** @type {{ rateLimiter: RateLimiterLike }} */ (service),
            rateLimitKey
          );
        }
        return { sent: true, attempts: attempt + 1 };
      }

      const apiError =
        parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        typeof parsed.error === 'string'
          ? parsed.error
          : rawBody.trim() || 'unexpected_webhook_response';
      const isRateLimited = apiError === 'ratelimited' || apiError === 'rate_limited';
      const retryAfterMs = isRateLimited ? parseRetryAfterMs(response) : null;

      if (retryAfterMs != null && retryAfterMs > INLINE_RETRY_CAP_MS) {
        return {
          sent: false,
          reason: 'rate_limited',
          error: apiError,
          waitTime: retryAfterMs,
          attempts: attempt + 1,
        };
      }

      if (attempt < MAX_RETRIES && RETRYABLE_SLACK_API_ERRORS.has(apiError)) {
        lastError = new Error(`Slack webhook error: ${apiError}`);
        await sleep(retryAfterMs ?? RETRY_DELAYS[attempt] ?? 0);
        continue;
      }

      return {
        sent: false,
        reason: isRateLimited ? 'rate_limited' : 'api_error',
        error: apiError,
        ...(retryAfterMs != null ? { waitTime: retryAfterMs } : {}),
        attempts: attempt + 1,
      };
    } catch (error) {
      clearTimeout(timeoutId);
      lastError = /** @type {Error} */ (error);

      if (attempt < MAX_RETRIES && isRetryableError(/** @type {Error} */ (error))) {
        console.warn(
          `[NotificationService] Slack network error, retrying (${attempt + 1}/${MAX_RETRIES})...`
        );
        await sleep(RETRY_DELAYS[attempt]);
        continue;
      }

      console.error(
        '[NotificationService] Slack error:',
        error instanceof Error ? error.message : String(error)
      );
      return {
        sent: false,
        reason: /** @type {Error} */ (error).name === 'AbortError' ? 'timeout' : 'fetch_error',
        error: error instanceof Error ? error.message : String(error),
        attempts: attempt + 1,
      };
    }
  }

  return {
    sent: false,
    reason: 'max_retries_exceeded',
    error: lastError?.message || 'Unknown error',
    attempts: MAX_RETRIES + 1,
  };
}

/**
 * @param {{ automationWebhookUrl?: string }} service
 * @param {string} event
 * @param {Record<string, unknown> | null | undefined} [data]
 * @returns {Promise<{ sent: boolean, reason?: string, status?: number, error?: string }>}
 */
export async function triggerAutomationWebhook(service, event, data) {
  if (!service.automationWebhookUrl) {
    console.log('[NotificationService] automation webhook not configured');
    return { sent: false, reason: 'not_configured' };
  }

  const payload = {
    event,
    timestamp: new Date().toISOString(),
    data: sanitizeData(data),
    source: 'job-dashboard',
    project: 'resume-monorepo',
  };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), WEBHOOK_TIMEOUT_MS);

  try {
    const response = await fetch(service.automationWebhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Source': 'job-dashboard',
        'X-Event-Type': event,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (response.ok) {
      console.log(`[NotificationService] automation webhook sent: ${event}`);
      return { sent: true };
    }

    const errorText = await response.text();
    console.warn(`[NotificationService] automation webhook failed: ${response.status}`);
    return {
      sent: false,
      reason: 'http_error',
      status: response.status,
      error: errorText,
    };
  } catch (error) {
    clearTimeout(timeoutId);
    console.warn(
      '[NotificationService] automation webhook error:',
      error instanceof Error ? error.message : String(error)
    );
    return {
      sent: false,
      reason: /** @type {Error} */ (error).name === 'AbortError' ? 'timeout' : 'network_error',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Post an interactive follow-up message to Slack's response_url.
 * @param {string | undefined} responseUrl
 * @param {Record<string, unknown>} payload
 * @returns {Promise<{ sent: boolean, reason?: string, status?: number, error?: string }>}
 */
export async function respondToSlackResponseUrl(responseUrl, payload) {
  if (!responseUrl) {
    return { sent: false, reason: 'not_configured' };
  }

  /** @type {URL} */
  let parsed;
  try {
    parsed = new URL(responseUrl);
  } catch {
    return { sent: false, reason: 'invalid_url', error: 'Invalid Slack response_url' };
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'hooks.slack.com') {
    return { sent: false, reason: 'invalid_url', error: 'Untrusted Slack response_url host' };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), SLACK_TIMEOUT_MS);

  try {
    const response = await fetch(parsed.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(payload),
      signal: controller.signal,
      redirect: 'manual',
    });
    clearTimeout(timeoutId);
    if (response.status >= 300 && response.status < 400) {
      return {
        sent: false,
        reason: 'redirect_blocked',
        status: response.status,
        error: 'Unexpected redirect from Slack response_url',
      };
    }
    if (response.status !== 200) {
      return {
        sent: false,
        reason: 'http_error',
        status: response.status,
        error: await response.text(),
      };
    }
    const rawBody = await response.text();
    if (rawBody === 'ok') {
      return { sent: true };
    }
    /** @type {{ ok?: unknown } | null} */
    let parsedBody = null;
    try {
      parsedBody = rawBody ? JSON.parse(rawBody) : null;
    } catch {
      parsedBody = null;
    }
    if (
      parsedBody &&
      typeof parsedBody === 'object' &&
      !Array.isArray(parsedBody) &&
      parsedBody.ok === true
    ) {
      return { sent: true };
    }
    return {
      sent: false,
      reason: 'api_error',
      status: response.status,
      error: rawBody.trim() || 'unexpected_response',
    };
  } catch (error) {
    clearTimeout(timeoutId);
    console.error('[NotificationService] Slack response_url error:', error);
    return {
      sent: false,
      reason: /** @type {Error} */ (error).name === 'AbortError' ? 'timeout' : 'fetch_error',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
