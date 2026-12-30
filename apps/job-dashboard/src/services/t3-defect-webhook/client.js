/**
 * Signed HTTP transport for outbound T3 Code defect webhook notifications.
 * Uses WebCrypto HMAC-SHA256 (`X-T3-Signature-256: sha256=<hex>`), bounded timeout,
 * and `redirect: 'manual'` for Cloudflare Workers compatibility.
 */

import { T3_DEFECT_WEBHOOK_EVENT } from './contract.js';
import { validateT3DefectWebhookUrl } from './url.js';

const DEFAULT_TIMEOUT_MS = 4_000;

/**
 * @typedef {{
 *   ok: boolean;
 *   statusCode?: number | null;
 *   error?: string | null;
 * }} WebhookDeliveryResult
 */

/**
 * Compute a prefixed HMAC-SHA256 hex signature for the raw UTF-8 request body.
 * @param {string} secret
 * @param {string} rawBody
 * @param {string} [prefix]
 * @returns {Promise<string>}
 */
export async function signT3DefectWebhookBody(secret, rawBody, prefix = 'sha256=') {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const digest = await crypto.subtle.sign('HMAC', key, encoder.encode(rawBody));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(
    ''
  );
  return `${prefix}${hex}`;
}

/**
 * POST a compact, HMAC-signed JSON payload to the configured T3 Code webhook without redirects.
 * Never logs the destination URL or HMAC secret.
 * @param {{
 *   webhookUrl: string;
 *   hmacSecret: string;
 *   payload: import('./contract.js').T3DefectWebhookPayload;
 *   timeoutMs?: number;
 *   allowLoopback?: boolean;
 *   fetchImpl?: typeof fetch;
 * }} params
 * @returns {Promise<WebhookDeliveryResult>}
 */
export async function postT3DefectWebhook({
  webhookUrl,
  hmacSecret,
  payload,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  allowLoopback = false,
  fetchImpl = fetch,
}) {
  /** @type {string} */
  let validatedUrl;
  try {
    validatedUrl = validateT3DefectWebhookUrl(webhookUrl, { allowLoopback });
  } catch {
    return { ok: false, statusCode: null, error: 'invalid_webhook_url' };
  }

  const cleanSecret = typeof hmacSecret === 'string' ? hmacSecret.trim() : '';
  if (!cleanSecret) {
    return { ok: false, statusCode: null, error: 'missing_hmac_secret' };
  }

  const body = JSON.stringify(payload);
  const signature = await signT3DefectWebhookBody(cleanSecret, body, 'sha256=');
  const boundedTimeout = Math.max(500, Math.min(10_000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), boundedTimeout);

  try {
    const response = await fetchImpl(validatedUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-T3-Event': T3_DEFECT_WEBHOOK_EVENT,
        'X-T3-Event-Id': payload.event_id,
        'X-T3-Signature-256': signature,
      },
      body,
      redirect: 'manual',
      signal: controller.signal,
    });

    await response.body?.cancel?.().catch(() => {});

    if (response.status >= 300 && response.status < 400) {
      return { ok: false, statusCode: response.status, error: 'redirect_blocked' };
    }
    if (response.status >= 200 && response.status < 300) {
      return { ok: true, statusCode: response.status, error: null };
    }
    return { ok: false, statusCode: response.status, error: `http_${response.status}` };
  } catch (error) {
    const isTimeout =
      error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
    return {
      ok: false,
      statusCode: null,
      error: isTimeout ? 'timeout' : error instanceof Error ? error.name : 'fetch_error',
    };
  } finally {
    clearTimeout(timer);
  }
}
