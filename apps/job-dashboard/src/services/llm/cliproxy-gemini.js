export const DEFAULT_CLIPROXY_BASE = 'https://cliproxy.jclee.me/v1';
export const DEFAULT_SCREENING_MODEL = 'gemini-flash-latest';
export const DEFAULT_FORM_MODEL = 'gemini-pro-latest';

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_RETRIES = 2;
const RETRY_BASE_DELAY_MS = 500;

/**
 * @typedef {{
 *   role: 'system' | 'user' | 'assistant';
 *   content: string;
 * }} ChatMessage
 *
 * @typedef {{
 *   CLIPROXY_BASE?: unknown;
 *   CLIPROXY_API_KEY?: unknown;
 *   CLIPROXY_MODEL?: unknown;
 *   CLIPROXY_PRO_MODEL?: unknown;
 *   [key: string]: unknown;
 * }} CliproxyEnv
 *
 * @typedef {{
 *   baseUrl?: string;
 *   apiKey?: string;
 *   screeningModel?: string;
 *   formModel?: string;
 *   fetcher?: typeof fetch;
 * }} CliproxyClientOptions
 *
 * @typedef {{
 *   messages: ChatMessage[];
 *   model?: string;
 *   temperature?: number;
 *   maxTokens?: number;
 *   timeoutMs?: number;
 *   reasoningEffort?: 'low' | 'medium' | 'high';
 * }} ChatRequestOptions
 */

export class CliproxyError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number; code?: string; retryable?: boolean }} [details]
   */
  constructor(message, details = {}) {
    super(message);
    this.name = 'CliproxyError';
    /** @type {number | undefined} */
    this.status = details.status;
    /** @type {string} */
    this.code = details.code || 'CLIPROXY_ERROR';
    /** @type {boolean} */
    this.retryable = details.retryable === true;
  }
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeBaseUrl(raw) {
  const value = typeof raw === 'string' && raw.trim() ? raw.trim() : DEFAULT_CLIPROXY_BASE;
  return value.replace(/\/+$/, '');
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeText(raw) {
  return typeof raw === 'string' ? raw.trim() : '';
}

/**
 * @param {CliproxyEnv | null | undefined} env
 * @returns {boolean}
 */
export function isCliproxyConfigured(env) {
  return Boolean(normalizeText(env?.CLIPROXY_API_KEY));
}

const MAX_RETRY_AFTER_MS = 10_000;

/**
 * Extracts a JSON object from raw model output, handling fenced blocks with surrounding prose.
 * @param {string} text
 * @returns {string}
 */
function extractJsonObject(text) {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced) return fenced[1].trim();
  const start = trimmed.indexOf('{');
  if (start === -1) return trimmed;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return trimmed.slice(start, i + 1);
    }
  }
  return trimmed;
}

/**
 * @param {Response} response
 * @param {number} fallbackMs
 * @returns {number}
 */
function parseRetryAfterMs(response, fallbackMs) {
  const raw = response.headers?.get?.('retry-after');
  if (!raw) return fallbackMs;
  const seconds = Number(raw.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, Math.round(seconds * 1000)));
  }
  const parsedDate = Date.parse(raw);
  if (Number.isFinite(parsedDate)) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, parsedDate - Date.now()));
  }
  return fallbackMs;
}

/**
 * @param {number} status
 * @returns {boolean}
 */
function isRetryableStatus(status) {
  return status === 429 || status >= 500;
}

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class CliproxyGeminiClient {
  /**
   * @param {CliproxyEnv | null | undefined} env
   * @param {CliproxyClientOptions} [options]
   */
  constructor(env = {}, options = {}) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl ?? env?.CLIPROXY_BASE);
    this.apiKey = normalizeText(options.apiKey ?? env?.CLIPROXY_API_KEY);
    this.screeningModel =
      normalizeText(options.screeningModel ?? env?.CLIPROXY_MODEL) || DEFAULT_SCREENING_MODEL;
    this.formModel =
      normalizeText(options.formModel ?? env?.CLIPROXY_PRO_MODEL) || DEFAULT_FORM_MODEL;
    this.fetcher =
      options.fetcher || /** @type {typeof fetch} */ ((...args) => globalThis.fetch(...args));
  }

  /**
   * @returns {boolean}
   */
  isConfigured() {
    return Boolean(this.apiKey);
  }

  /**
   * @param {ChatRequestOptions & { jsonMode?: boolean }} request
   * @returns {Promise<{ content: string; model: string }>}
   */
  async #requestCompletion(request) {
    if (!this.apiKey) {
      throw new CliproxyError('CLIPROXY_API_KEY is not configured', {
        code: 'CLIPROXY_NOT_CONFIGURED',
      });
    }
    const model = normalizeText(request.model) || this.screeningModel;
    const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    /** @type {Record<string, unknown>} */
    const body = {
      model,
      messages: request.messages,
      temperature: request.temperature ?? 0.2,
      max_tokens: request.maxTokens ?? 1024,
    };
    if (request.jsonMode) {
      body.response_format = { type: 'json_object' };
    }
    if (request.reasoningEffort) {
      body.reasoning_effort = request.reasoningEffort;
    }

    const endpoint = `${this.baseUrl}/chat/completions`;
    /** @type {CliproxyError | null} */
    let lastError = null;
    let droppedResponseFormat = false;
    let droppedReasoningEffort = false;

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
      try {
        const response = await this.fetcher(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (!response.ok) {
          const detail = (await response.text().catch(() => '')).slice(0, 300);
          if (
            response.status === 400 &&
            body.response_format &&
            !droppedResponseFormat &&
            /response_format/i.test(detail)
          ) {
            delete body.response_format;
            droppedResponseFormat = true;
            attempt -= 1;
            continue;
          }
          if (
            response.status === 400 &&
            body.reasoning_effort &&
            !droppedReasoningEffort &&
            /reasoning_effort/i.test(detail)
          ) {
            delete body.reasoning_effort;
            droppedReasoningEffort = true;
            attempt -= 1;
            continue;
          }
          const err = new CliproxyError(
            `Cliproxy request failed (${response.status}): ${detail || response.statusText}`,
            {
              status: response.status,
              code: response.status === 429 ? 'CLIPROXY_RATE_LIMITED' : 'CLIPROXY_HTTP_ERROR',
              retryable: isRetryableStatus(response.status),
            }
          );
          if (err.retryable && attempt < MAX_RETRIES) {
            lastError = err;
            const fallbackDelay = RETRY_BASE_DELAY_MS * 2 ** attempt;
            const delayMs =
              response.status === 429 ? parseRetryAfterMs(response, fallbackDelay) : fallbackDelay;
            await sleep(delayMs);
            continue;
          }
          throw err;
        }

        const payload =
          /** @type {{ model?: unknown; choices?: Array<{ message?: { content?: unknown } }> } | null} */ (
            await response.json()
          );
        const content = extractContentText(payload?.choices?.[0]?.message?.content);
        if (!content) {
          throw new CliproxyError('Cliproxy returned empty completion content', {
            code: 'CLIPROXY_EMPTY_RESPONSE',
          });
        }
        return {
          content,
          model: normalizeText(payload?.model) || model,
        };
      } catch (error) {
        if (error instanceof CliproxyError) {
          throw error;
        }
        const message = error instanceof Error ? error.message : String(error);
        const isTimeout =
          error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
        const maxAttempts = isTimeout ? 1 : MAX_RETRIES;
        lastError = new CliproxyError(`Cliproxy network error: ${message}`, {
          code: isTimeout ? 'CLIPROXY_TIMEOUT' : 'CLIPROXY_NETWORK_ERROR',
          retryable: true,
        });
        if (attempt < maxAttempts) {
          await sleep(RETRY_BASE_DELAY_MS * 2 ** attempt);
          continue;
        }
        throw lastError;
      }
    }

    throw lastError || new CliproxyError('Cliproxy request failed');
  }

  /**
   * @param {ChatRequestOptions} options
   * @returns {Promise<{ data: Record<string, unknown>; model: string }>}
   */
  async chatJson(options) {
    /** @type {CliproxyError | null} */
    let lastJsonError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const messages =
        attempt === 0
          ? options.messages
          : [
              ...options.messages,
              {
                role: /** @type {const} */ ('user'),
                content: 'Return a single valid JSON object only, with no extra text.',
              },
            ];
      const result = await this.#requestCompletion({
        ...options,
        messages,
        temperature: options.temperature ?? 0.2,
        jsonMode: true,
      });
      const cleaned = extractJsonObject(result.content);
      let parsed;
      try {
        parsed = JSON.parse(cleaned);
      } catch (error) {
        lastJsonError = new CliproxyError(
          `Cliproxy returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
          { code: 'CLIPROXY_INVALID_JSON' }
        );
        continue;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        lastJsonError = new CliproxyError('Cliproxy JSON response must be an object', {
          code: 'CLIPROXY_INVALID_JSON',
        });
        continue;
      }
      return {
        data: /** @type {Record<string, unknown>} */ (parsed),
        model: result.model,
      };
    }
    throw lastJsonError || new CliproxyError('Cliproxy returned invalid JSON');
  }

  /**
   * @param {ChatRequestOptions} options
   * @returns {Promise<{ text: string; model: string }>}
   */
  async chatText(options) {
    const result = await this.#requestCompletion({
      ...options,
      temperature: options.temperature ?? 0.3,
      jsonMode: false,
    });
    return {
      text: result.content.trim(),
      model: result.model,
    };
  }
}

/**
 * @param {unknown} content
 * @returns {string}
 */
function extractContentText(content) {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && typeof part.text === 'string') return part.text;
        return '';
      })
      .join('')
      .trim();
  }
  return '';
}
