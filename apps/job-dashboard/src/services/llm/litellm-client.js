export const DEFAULT_LITELLM_BASE_URL = 'https://gateway.jclee.me/v1';
export const DEFAULT_SCREENING_MODEL = 'gemini-flash-latest';
export const DEFAULT_FORM_MODEL = 'gemini-pro-latest';

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_RETRIES = 2;
const RETRY_BASE_DELAY_MS = 500;
const MAX_RETRY_AFTER_MS = 10_000;
const API_VERSION_SUFFIX_PATTERN = /\/v\d+(?:[a-z0-9_-]*)?$/i;
const BEARER_TOKEN_PATTERN = /Bearer\s+\S+/gi;
const SK_TOKEN_PATTERN = /\bsk-[A-Za-z0-9_-]{6,}\b/g;

/**
 * @typedef {{
 *   role: 'system' | 'user' | 'assistant';
 *   content: string;
 * }} ChatMessage
 *
 * @typedef {{
 *   LITELLM_BASE_URL?: unknown;
 *   LITELLM_API_KEY?: unknown;
 *   LITELLM_MODEL?: unknown;
 *   LITELLM_PRO_MODEL?: unknown;
 *   CLIPROXY_BASE?: unknown;
 *   CLIPROXY_API_KEY?: unknown;
 *   CLIPROXY_MODEL?: unknown;
 *   CLIPROXY_PRO_MODEL?: unknown;
 *   [key: string]: unknown;
 * }} LiteLlmEnv
 *
 * @typedef {{
 *   baseUrl?: string;
 *   apiKey?: string;
 *   screeningModel?: string;
 *   formModel?: string;
 *   fetcher?: typeof fetch;
 * }} LiteLlmClientOptions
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

export class LiteLlmError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number; code?: string; retryable?: boolean }} [details]
   */
  constructor(message, details = {}) {
    super(message);
    this.name = 'LiteLlmError';
    /** @type {number | undefined} */
    this.status = details.status;
    /** @type {string} */
    this.code = details.code || 'LITELLM_ERROR';
    /** @type {boolean} */
    this.retryable = details.retryable === true;
  }
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeText(raw) {
  return typeof raw === 'string' ? raw.trim() : '';
}

/**
 * Normalizes a LiteLLM gateway base URL by trimming trailing slashes and appending `/v1`
 * when no API version segment is present. Slash-only inputs fall back to the default URL.
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeLiteLlmBaseUrl(raw) {
  const cleaned = normalizeText(raw).replace(/\/+$/, '');
  const trimmed = cleaned || DEFAULT_LITELLM_BASE_URL;
  if (API_VERSION_SUFFIX_PATTERN.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed}/v1`;
}

/**
 * Redacts API keys and bearer tokens from upstream error details before logging or throwing.
 * @param {string} text
 * @param {string} [apiKey]
 * @returns {string}
 */
function redactSecretText(text, apiKey = '') {
  let result = text;
  if (apiKey) {
    result = result.replaceAll(apiKey, '[redacted]');
  }
  return result
    .replace(BEARER_TOKEN_PATTERN, 'Bearer [redacted]')
    .replace(SK_TOKEN_PATTERN, '[redacted]');
}

/**
 * Resolves a coherent provider profile so `LITELLM_API_KEY` and `CLIPROXY_API_KEY` are never
 * transmitted to the opposite host during transition rollouts.
 * @param {LiteLlmEnv | null | undefined} env
 * @param {LiteLlmClientOptions} [options]
 * @returns {{ baseUrl: string; apiKey: string; screeningModel: string; formModel: string }}
 */
function resolveProviderConfig(env = {}, options = {}) {
  const explicitKey = normalizeText(options.apiKey);
  const liteLlmKey = normalizeText(env?.LITELLM_API_KEY);
  const explicitBase = normalizeText(options.baseUrl);

  if (explicitKey || liteLlmKey) {
    return {
      baseUrl: normalizeLiteLlmBaseUrl(explicitBase || env?.LITELLM_BASE_URL),
      apiKey: explicitKey || liteLlmKey,
      screeningModel:
        normalizeText(options.screeningModel) ||
        normalizeText(env?.LITELLM_MODEL) ||
        DEFAULT_SCREENING_MODEL,
      formModel:
        normalizeText(options.formModel) ||
        normalizeText(env?.LITELLM_PRO_MODEL) ||
        DEFAULT_FORM_MODEL,
    };
  }

  const legacyKey = normalizeText(env?.CLIPROXY_API_KEY);
  const legacyBase = explicitBase || normalizeText(env?.CLIPROXY_BASE);
  if (legacyKey && legacyBase) {
    return {
      baseUrl: normalizeLiteLlmBaseUrl(legacyBase),
      apiKey: legacyKey,
      screeningModel:
        normalizeText(options.screeningModel) ||
        normalizeText(env?.CLIPROXY_MODEL) ||
        DEFAULT_SCREENING_MODEL,
      formModel:
        normalizeText(options.formModel) ||
        normalizeText(env?.CLIPROXY_PRO_MODEL) ||
        DEFAULT_FORM_MODEL,
    };
  }

  return {
    baseUrl: normalizeLiteLlmBaseUrl(explicitBase || env?.LITELLM_BASE_URL),
    apiKey: '',
    screeningModel:
      normalizeText(options.screeningModel) ||
      normalizeText(env?.LITELLM_MODEL) ||
      DEFAULT_SCREENING_MODEL,
    formModel:
      normalizeText(options.formModel) ||
      normalizeText(env?.LITELLM_PRO_MODEL) ||
      DEFAULT_FORM_MODEL,
  };
}

/**
 * @param {LiteLlmEnv | null | undefined} env
 * @returns {boolean}
 */
export function isLiteLlmConfigured(env) {
  return Boolean(resolveProviderConfig(env).apiKey);
}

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
  const raw = response.headers?.get?.('retry-after')?.trim();
  if (!raw) return fallbackMs;
  const seconds = Number(raw);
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

export class LiteLlmClient {
  /**
   * @param {LiteLlmEnv | null | undefined} env
   * @param {LiteLlmClientOptions} [options]
   */
  constructor(env = {}, options = {}) {
    const resolved = resolveProviderConfig(env, options);
    this.baseUrl = resolved.baseUrl;
    this.apiKey = resolved.apiKey;
    this.screeningModel = resolved.screeningModel;
    this.formModel = resolved.formModel;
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
      throw new LiteLlmError('LITELLM_API_KEY is not configured', {
        code: 'LITELLM_NOT_CONFIGURED',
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
    /** @type {LiteLlmError | null} */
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
          const detail = redactSecretText(await response.text().catch(() => ''), this.apiKey).slice(
            0,
            300
          );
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
          const err = new LiteLlmError(
            `LiteLLM request failed (${response.status}): ${detail || response.statusText}`,
            {
              status: response.status,
              code: response.status === 429 ? 'LITELLM_RATE_LIMITED' : 'LITELLM_HTTP_ERROR',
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

        /** @type {{ model?: unknown; choices?: Array<{ message?: { content?: unknown } }> } | null} */
        let payload;
        try {
          payload =
            /** @type {{ model?: unknown; choices?: Array<{ message?: { content?: unknown } }> } | null} */ (
              await response.json()
            );
        } catch (parseError) {
          const detail = redactSecretText(
            parseError instanceof Error ? parseError.message : String(parseError),
            this.apiKey
          );
          throw new LiteLlmError(`LiteLLM returned invalid JSON payload: ${detail}`, {
            code: 'LITELLM_INVALID_JSON',
          });
        }
        const content = extractContentText(payload?.choices?.[0]?.message?.content);
        if (!content) {
          throw new LiteLlmError('LiteLLM returned empty completion content', {
            code: 'LITELLM_EMPTY_RESPONSE',
          });
        }
        return {
          content,
          model: normalizeText(payload?.model) || model,
        };
      } catch (error) {
        if (error instanceof LiteLlmError) {
          throw error;
        }
        const message = redactSecretText(
          error instanceof Error ? error.message : String(error),
          this.apiKey
        );
        const isTimeout =
          error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
        const maxAttempts = isTimeout ? 1 : MAX_RETRIES;
        lastError = new LiteLlmError(`LiteLLM network error: ${message}`, {
          code: isTimeout ? 'LITELLM_TIMEOUT' : 'LITELLM_NETWORK_ERROR',
          retryable: true,
        });
        if (attempt < maxAttempts) {
          await sleep(RETRY_BASE_DELAY_MS * 2 ** attempt);
          continue;
        }
        throw lastError;
      }
    }

    throw lastError || new LiteLlmError('LiteLLM request failed');
  }

  /**
   * @param {ChatRequestOptions} options
   * @returns {Promise<{ data: Record<string, unknown>; model: string }>}
   */
  async chatJson(options) {
    /** @type {LiteLlmError | null} */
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
        lastJsonError = new LiteLlmError(
          `LiteLLM returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
          { code: 'LITELLM_INVALID_JSON' }
        );
        continue;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        lastJsonError = new LiteLlmError('LiteLLM JSON response must be an object', {
          code: 'LITELLM_INVALID_JSON',
        });
        continue;
      }
      return {
        data: /** @type {Record<string, unknown>} */ (parsed),
        model: result.model,
      };
    }
    throw lastJsonError || new LiteLlmError('LiteLLM returned invalid JSON');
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
