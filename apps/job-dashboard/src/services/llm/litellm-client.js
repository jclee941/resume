export const DEFAULT_LITELLM_BASE_URL = 'https://gateway.jclee.me/v1';
export const DEFAULT_LITELLM_MODEL_CHAIN = Object.freeze([
  'gemini-helium',
  'ais-helium',
  'gemini-4-neon',
  'ais-4-neon',
]);
export const DEFAULT_SCREENING_MODEL = DEFAULT_LITELLM_MODEL_CHAIN[0];
export const DEFAULT_FORM_MODEL = DEFAULT_LITELLM_MODEL_CHAIN[0];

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
 *   LITELLM_FALLBACK_MODELS?: unknown;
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
 *   fallbackModels?: string | readonly string[];
 *   fetcher?: typeof fetch;
 * }} LiteLlmClientOptions
 *
 * @typedef {{
 *   messages: ChatMessage[];
 *   model?: string;
 *   models?: readonly string[];
 *   temperature?: number;
 *   maxTokens?: number;
 *   timeoutMs?: number;
 *   reasoningEffort?: 'low' | 'medium' | 'high';
 * }} ChatRequestOptions
 */

export class LiteLlmError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number; code?: string; retryable?: boolean; fallbackable?: boolean }} [details]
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
    /** @type {boolean} */
    this.fallbackable = details.fallbackable === true;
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
 * Parses a comma-separated string or string array into an ordered, deduplicated list of model IDs.
 * Explicit `'none'` or empty input resolves to an empty list.
 * @param {unknown} raw
 * @returns {string[]}
 */
export function parseModelList(raw) {
  /** @type {string[]} */
  let parts = [];
  if (Array.isArray(raw)) {
    parts = raw.map((item) => normalizeText(item));
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.toLowerCase() === 'none') {
      return [];
    }
    parts = trimmed.split(',').map((item) => item.trim());
  }
  /** @type {string[]} */
  const out = [];
  /** @type {Set<string>} */
  const seen = new Set();
  for (const part of parts) {
    if (!part || part.toLowerCase() === 'none' || seen.has(part)) continue;
    seen.add(part);
    out.push(part);
  }
  return out;
}

/**
 * Builds an ordered, deduplicated model fallback chain.
 * - When `fallbackRaw` is explicitly provided (`''`, `'none'`, `[]`, or comma-separated list),
 *   appends those fallbacks to the primary model(s).
 * - When neither primary nor fallback is specified, defaults to `DEFAULT_LITELLM_MODEL_CHAIN`.
 * - When only primary is specified, keeps the explicitly requested primary model list.
 * @param {unknown} primaryRaw
 * @param {unknown} fallbackRaw
 * @param {readonly string[]} defaultChain
 * @returns {string[]}
 */
function resolveModelChain(primaryRaw, fallbackRaw, defaultChain) {
  const primary = parseModelList(primaryRaw);
  const hasExplicitFallback = fallbackRaw !== undefined && fallbackRaw !== null;
  if (hasExplicitFallback) {
    const base = primary.length > 0 ? primary : [defaultChain[0]];
    return parseModelList([...base, ...parseModelList(fallbackRaw)]);
  }
  if (primary.length > 0) {
    return primary;
  }
  return [...defaultChain];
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
 * @returns {{
 *   baseUrl: string;
 *   apiKey: string;
 *   screeningModel: string;
 *   formModel: string;
 *   screeningModels: string[];
 *   formModels: string[];
 * }}
 */
function resolveProviderConfig(env = {}, options = {}) {
  const explicitKey = normalizeText(options.apiKey);
  const liteLlmKey = normalizeText(env?.LITELLM_API_KEY);
  const explicitBase = normalizeText(options.baseUrl);
  const fallbackRaw =
    options.fallbackModels !== undefined ? options.fallbackModels : env?.LITELLM_FALLBACK_MODELS;

  if (explicitKey || liteLlmKey) {
    const screeningModels = resolveModelChain(
      options.screeningModel ?? env?.LITELLM_MODEL,
      fallbackRaw,
      DEFAULT_LITELLM_MODEL_CHAIN
    );
    const formModels = resolveModelChain(
      options.formModel ?? env?.LITELLM_PRO_MODEL,
      fallbackRaw,
      DEFAULT_LITELLM_MODEL_CHAIN
    );
    return {
      baseUrl: normalizeLiteLlmBaseUrl(explicitBase || env?.LITELLM_BASE_URL),
      apiKey: explicitKey || liteLlmKey,
      screeningModel: screeningModels[0],
      formModel: formModels[0],
      screeningModels,
      formModels,
    };
  }

  const legacyKey = normalizeText(env?.CLIPROXY_API_KEY);
  const legacyBase = explicitBase || normalizeText(env?.CLIPROXY_BASE);
  if (legacyKey && legacyBase) {
    const screeningModels = resolveModelChain(
      options.screeningModel ?? env?.CLIPROXY_MODEL,
      options.fallbackModels,
      DEFAULT_LITELLM_MODEL_CHAIN
    );
    const formModels = resolveModelChain(
      options.formModel ?? env?.CLIPROXY_PRO_MODEL,
      options.fallbackModels,
      DEFAULT_LITELLM_MODEL_CHAIN
    );
    return {
      baseUrl: normalizeLiteLlmBaseUrl(legacyBase),
      apiKey: legacyKey,
      screeningModel: screeningModels[0],
      formModel: formModels[0],
      screeningModels,
      formModels,
    };
  }

  const screeningModels = resolveModelChain(
    options.screeningModel ?? env?.LITELLM_MODEL,
    fallbackRaw,
    DEFAULT_LITELLM_MODEL_CHAIN
  );
  const formModels = resolveModelChain(
    options.formModel ?? env?.LITELLM_PRO_MODEL,
    fallbackRaw,
    DEFAULT_LITELLM_MODEL_CHAIN
  );
  return {
    baseUrl: normalizeLiteLlmBaseUrl(explicitBase || env?.LITELLM_BASE_URL),
    apiKey: '',
    screeningModel: screeningModels[0],
    formModel: formModels[0],
    screeningModels,
    formModels,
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
    /** @type {readonly string[]} */
    this.screeningModels = Object.freeze([...resolved.screeningModels]);
    /** @type {readonly string[]} */
    this.formModels = Object.freeze([...resolved.formModels]);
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
   * @param {ChatRequestOptions} request
   * @returns {string[]}
   */
  #resolveRequestModels(request) {
    if (Array.isArray(request.models)) {
      const explicitList = parseModelList(request.models);
      if (explicitList.length > 0) return explicitList;
    }
    const requested = normalizeText(request.model);
    if (requested) {
      if (requested === this.screeningModel) return [...this.screeningModels];
      if (requested === this.formModel) return [...this.formModels];
      const parsed = parseModelList(requested);
      if (parsed.length > 0) return parsed;
    }
    return [...this.screeningModels];
  }

  /**
   * @param {string} model
   * @param {ChatRequestOptions & { jsonMode?: boolean }} request
   * @param {{ hasNextModel: boolean; isOnlyModel: boolean }} policy
   * @returns {Promise<{ content: string; model: string }>}
   */
  async #requestSingleModel(model, request, policy) {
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
    const maxRetries = policy.isOnlyModel ? MAX_RETRIES : policy.hasNextModel ? 0 : 1;
    const timeoutMaxRetries = policy.isOnlyModel ? 1 : 0;
    /** @type {LiteLlmError | null} */
    let lastError = null;
    let droppedResponseFormat = false;
    let droppedReasoningEffort = false;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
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
          const isModelUnavailable = response.status === 404;
          const retryable = isRetryableStatus(response.status);
          const err = new LiteLlmError(
            `LiteLLM request failed (${response.status}): ${detail || response.statusText}`,
            {
              status: response.status,
              code:
                response.status === 429
                  ? 'LITELLM_RATE_LIMITED'
                  : isModelUnavailable
                    ? 'LITELLM_MODEL_UNAVAILABLE'
                    : 'LITELLM_HTTP_ERROR',
              retryable,
              fallbackable: retryable || isModelUnavailable,
            }
          );
          if (err.retryable && attempt < maxRetries) {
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
          if (!(parseError instanceof SyntaxError)) {
            throw parseError;
          }
          const detail = redactSecretText(parseError.message, this.apiKey);
          throw new LiteLlmError(`LiteLLM returned invalid JSON payload: ${detail}`, {
            code: 'LITELLM_INVALID_JSON',
          });
        }
        const content = extractContentText(payload?.choices?.[0]?.message?.content);
        if (!content) {
          throw new LiteLlmError('LiteLLM returned empty completion content', {
            code: 'LITELLM_EMPTY_RESPONSE',
            fallbackable: true,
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
        const maxAttempts = isTimeout ? timeoutMaxRetries : maxRetries;
        lastError = new LiteLlmError(`LiteLLM network error: ${message}`, {
          code: isTimeout ? 'LITELLM_TIMEOUT' : 'LITELLM_NETWORK_ERROR',
          retryable: true,
          fallbackable: true,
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
   * @param {ChatRequestOptions & { jsonMode?: boolean }} request
   * @returns {Promise<{ content: string; model: string; requestedModel: string; remainingModels: string[] }>}
   */
  async #requestCompletion(request) {
    if (!this.apiKey) {
      throw new LiteLlmError('LITELLM_API_KEY is not configured', {
        code: 'LITELLM_NOT_CONFIGURED',
      });
    }
    const models = this.#resolveRequestModels(request);
    const isOnlyModel = models.length === 1;
    /** @type {LiteLlmError | null} */
    let lastError = null;

    for (let idx = 0; idx < models.length; idx += 1) {
      const model = models[idx];
      const hasNextModel = idx < models.length - 1;
      try {
        const result = await this.#requestSingleModel(model, request, {
          hasNextModel,
          isOnlyModel,
        });
        return {
          ...result,
          requestedModel: model,
          remainingModels: models.slice(idx),
        };
      } catch (error) {
        const llmError =
          error instanceof LiteLlmError
            ? error
            : new LiteLlmError(error instanceof Error ? error.message : String(error));
        if (hasNextModel && llmError.fallbackable) {
          lastError = llmError;
          console.warn(
            `[LiteLlmClient] fallback ${model} -> ${models[idx + 1]} (${llmError.code}${llmError.status ? `:${llmError.status}` : ''})`
          );
          continue;
        }
        throw llmError;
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
    /** @type {readonly string[] | undefined} */
    let repairModels;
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
        ...(repairModels ? { models: repairModels } : {}),
        messages,
        temperature: options.temperature ?? 0.2,
        jsonMode: true,
      });
      repairModels = result.remainingModels;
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
