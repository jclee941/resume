/**
 * @typedef {Object} RateLimitPolicy
 * @property {number} limit
 * @property {number} windowSec
 */

/**
 * @typedef {Object} RateLimitKvNamespace
 * @property {(key: string, options?: { type?: string }) => Promise<{ until?: number, count?: number } | null>} get
 * @property {(key: string, value: string, options?: { expirationTtl?: number }) => Promise<void>} put
 */

/**
 * @typedef {Object} KvSlidingWindowOptions
 * @property {RateLimitKvNamespace} [kv]
 * @property {Record<string, RateLimitPolicy>} [policies]
 * @property {number} [strikeTtlSec]
 * @property {number} [blockTtlSec]
 * @property {(promise: Promise<unknown>) => void} [waitUntil]
 */

/**
 * @typedef {{ ok: true; headers?: Record<string, string> }
 *   | { ok: false; status: number; error: string; headers: Record<string, string> }} RateLimitResult
 */

const DEFAULT_POLICIES = {
  auth: { limit: 10, windowSec: 60 },
  webhook: { limit: 20, windowSec: 60 },
  api: { limit: 80, windowSec: 60 },
  dashboard: { limit: 180, windowSec: 60 },
};

const DEFAULT_STRIKE_TTL_SEC = 300;
const DEFAULT_BLOCK_TTL_SEC = 60;

/**
 * @param {Request} request
 * @returns {string}
 */
function getClientIp(request) {
  return (
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

/**
 * @param {string} pathname
 * @param {Record<string, RateLimitPolicy>} policies
 * @returns {[string, RateLimitPolicy]}
 */
function getPolicy(pathname, policies) {
  if (pathname.startsWith('/api/auth')) return ['auth', policies.auth];
  if (pathname === '/mcp' || pathname.startsWith('/api/')) return ['api', policies.api];
  return ['dashboard', policies.dashboard];
}

/**
 * @param {string} pathname
 * @returns {string}
 */
function normalizeEndpoint(pathname) {
  return (
    pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, ':id').replace(/\/\d+(?=\/|$)/g, '/:id') || '/'
  );
}

/**
 * @param {RateLimitPolicy} policy
 * @param {number} remaining
 * @param {number} resetAt
 * @returns {Record<string, string>}
 */
function getHeaderSet(policy, remaining, resetAt) {
  return {
    'X-RateLimit-Limit': String(policy.limit),
    'X-RateLimit-Remaining': String(Math.max(remaining, 0)),
    'X-RateLimit-Reset': String(resetAt),
  };
}

/**
 * Best-effort Cloudflare KV fixed-window limiter with strike and block state.
 * KV reads/writes are not atomic; use Cloudflare native rate limiting for hard enforcement.
 *
 * @param {Request} request
 * @param {string} pathname
 * @param {{ RATE_LIMIT_KV?: RateLimitKvNamespace }} [env]
 * @param {KvSlidingWindowOptions} [options]
 * @returns {Promise<RateLimitResult>}
 */
export async function checkKvSlidingWindowRateLimit(request, pathname, env, options = {}) {
  const kv = options.kv || env?.RATE_LIMIT_KV;
  if (!kv) return { ok: true };

  const policies = { ...DEFAULT_POLICIES, ...options.policies };
  const strikeTtlSec = options.strikeTtlSec || DEFAULT_STRIKE_TTL_SEC;
  const blockTtlSec = options.blockTtlSec || DEFAULT_BLOCK_TTL_SEC;
  const [policyName, policy] = getPolicy(pathname, policies);
  const endpoint = normalizeEndpoint(pathname);
  const baseKey = `ratelimit:v2:${policyName}:${getClientIp(request)}:${endpoint}`;

  try {
    const now = Math.floor(Date.now() / 1000);
    const blockKey = `${baseKey}:block`;
    const windowStart = Math.floor(now / policy.windowSec) * policy.windowSec;
    const resetAt = windowStart + policy.windowSec;
    const windowKey = `${baseKey}:window:${windowStart}`;
    const [blockResult, currentResult] = await Promise.allSettled([
      kv.get(blockKey, { type: 'json' }),
      kv.get(windowKey, { type: 'json' }),
    ]);
    if (blockResult.status === 'fulfilled') {
      const blockState = blockResult.value;
      if (blockState?.until && blockState.until > now) {
        const retryAfter = blockState.until - now;
        return blocked(policy, blockState.until, retryAfter);
      }
    }
    if (blockResult.status === 'rejected') throw blockResult.reason;
    if (currentResult.status === 'rejected') throw currentResult.reason;
    const current = currentResult.value;

    const count = current?.count || 0;

    if (count + 1 <= policy.limit) {
      const payload = JSON.stringify({ count: count + 1 });
      const putOptions = { expirationTtl: policy.windowSec + 5 };
      if (typeof options.waitUntil === 'function' && policyName !== 'auth') {
        options.waitUntil(
          Promise.resolve()
            .then(() => kv.put(windowKey, payload, putOptions))
            .catch((error) => {
              console.error('Rate limit KV write error:', error);
            })
        );
      } else {
        await kv.put(windowKey, payload, putOptions);
      }
      return { ok: true, headers: getHeaderSet(policy, policy.limit - count - 1, resetAt) };
    }

    const strikeKey = `${baseKey}:strikes`;
    const strikeState = await kv.get(strikeKey, { type: 'json' });
    const strikes = (strikeState?.count || 0) + 1;
    await kv.put(strikeKey, JSON.stringify({ count: strikes }), { expirationTtl: strikeTtlSec });

    if (strikes === 1) {
      return {
        ok: true,
        headers: {
          ...getHeaderSet(policy, 0, resetAt),
          'X-RateLimit-Warn': 'true',
          'X-RateLimit-Violation': '1',
        },
      };
    }
    if (strikes === 2) {
      return tooMany(policy, resetAt, resetAt - now);
    }

    const blockedUntil = now + blockTtlSec;
    await kv.put(blockKey, JSON.stringify({ until: blockedUntil }), { expirationTtl: blockTtlSec });
    return blocked(policy, blockedUntil, blockTtlSec);
  } catch (error) {
    console.error('Rate limit KV error:', error);
    return { ok: true };
  }
}

/**
 * @param {RateLimitPolicy} policy
 * @param {number} resetAt
 * @param {number} retryAfter
 * @returns {Extract<RateLimitResult, { ok: false }>}
 */
function tooMany(policy, resetAt, retryAfter) {
  return {
    ok: false,
    status: 429,
    error: 'Too many requests',
    headers: {
      'Retry-After': String(retryAfter),
      ...getHeaderSet(policy, 0, resetAt),
      'X-RateLimit-Violation': '2',
    },
  };
}

/**
 * @param {RateLimitPolicy} policy
 * @param {number} resetAt
 * @param {number} retryAfter
 * @returns {Extract<RateLimitResult, { ok: false }>}
 */
function blocked(policy, resetAt, retryAfter) {
  return {
    ok: false,
    status: 429,
    error: 'Too many requests - temporarily blocked',
    headers: {
      'Retry-After': String(retryAfter),
      ...getHeaderSet(policy, 0, resetAt),
      'X-RateLimit-Blocked': 'true',
      'X-RateLimit-Violation': '3',
    },
  };
}

/**
 * @param {Response} response
 * @param {Record<string, string>} [headers]
 * @returns {Response}
 */
export function addRateLimitHeaders(response, headers) {
  if (!headers) return response;
  const newHeaders = new Headers(response.headers);
  for (const [key, value] of Object.entries(headers)) newHeaders.set(key, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: newHeaders,
  });
}

export const RATE_LIMIT_POLICIES = DEFAULT_POLICIES;
