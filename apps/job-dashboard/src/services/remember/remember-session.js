/**
 * @fileoverview Remember login for the Worker, stored like the other platforms as an encrypted
 * KV session (`auth:remember`). The web login (POST rememberapp.co.kr/auths/login) needs the
 * `_remember_device_id` cookie and answers with the session token in its body
 * (`data.device.token`), which the career APIs take as `Authorization: Token token=<token>`. The
 * request runs through `rememberFetch` (Browser Rendering REST), since Remember's WAF blocks
 * Cloudflare egress.
 * @module services/remember/remember-session
 */
import { readPlatformSession, writePlatformSession } from '../platform-session.js';
import {
  AUTH_REMEMBER_KEY,
  REMEMBER_SESSION_TTL_S,
  REMEMBER_WEB_URL,
  RememberApiError,
  parseJson,
  rememberAuthHeaders,
} from './remember-api.js';
import { rememberFetch } from './remember-fetch.js';
import {
  REMEMBER_MFA_REQUIRED,
  RememberMfaRequiredError,
  initiateRememberMfa,
  peekActiveRememberMfaChallenge,
  sanitizeUpstreamMessage,
} from './remember-mfa.js';

export { AUTH_REMEMBER_KEY, REMEMBER_SESSION_TTL_S };

/**
 * @typedef {import('./remember-mfa.js').RememberMfaEnv & {
 *   REMEMBER_EMAIL?: string;
 *   REMEMBER_PASSWORD?: string;
 * }} RememberEnv
 */

/**
 * @param {RememberEnv} env
 * @param {{ fetchImpl?: typeof fetch }} [opts]
 * @returns {Promise<string>} the session token
 */
export async function mintRememberToken(env, { fetchImpl = rememberFetch(env) } = {}) {
  const { REMEMBER_EMAIL: email, REMEMBER_PASSWORD: password, REMEMBER_DEVICE_ID: deviceId } = env;
  if (!email || !password || !deviceId) {
    throw new Error('REMEMBER_EMAIL, REMEMBER_PASSWORD and REMEMBER_DEVICE_ID are required');
  }
  const response = await fetchImpl(`${REMEMBER_WEB_URL}/auths/login`, {
    method: 'POST',
    headers: rememberAuthHeaders(deviceId),
    body: JSON.stringify({ email, password }),
  });
  const payload = parseJson(await response.text());
  if (!response.ok || payload?.code !== 'ok') {
    const detail = sanitizeUpstreamMessage(payload?.message);
    const suffix = detail ? `: ${detail}` : '';
    throw new Error(`Remember login failed (${response.status} ${payload?.code ?? ''})${suffix}`);
  }
  const mfa = payload?.data?.mfa;
  if (
    mfa?.required === true &&
    typeof mfa.verification_token === 'string' &&
    mfa.verification_token
  ) {
    throw new RememberMfaRequiredError(mfa);
  }
  const token = payload?.data?.device?.token;
  if (typeof token !== 'string' || !token) {
    throw new Error('Remember login returned no token');
  }
  return token;
}

/**
 * Mint a Remember session and store it encrypted in KV. When Remember requires SMS MFA, triggers
 * (or reuses) an encrypted KV challenge unless `initiateMfa: false` is passed (the default for
 * unattended background callers). Never throws.
 * @param {RememberEnv} env
 * @param {{
 *   fetchImpl?: typeof fetch;
 *   initiateMfa?: boolean;
 *   clock?: () => number;
 *   notify?: (env: RememberEnv, text: string) => Promise<unknown>;
 * }} [opts]
 * @returns {Promise<
 *   | { ok: true; key: string; length: number }
 *   | {
 *       ok: false;
 *       error: string;
 *       code?: string;
 *       mfaRequired?: boolean;
 *       mfaInitiated?: boolean;
 *       maskedPhone?: string | null;
 *       alreadyPending?: boolean;
 *       limitReached?: boolean;
 *       expiresAt?: string;
 *       smsExpiresAt?: string;
 *     }
 * >}
 */
export async function refreshRememberSession(env, opts = {}) {
  if (!env?.SESSIONS?.put) {
    return { ok: false, error: 'SESSIONS KV binding is required' };
  }
  const initiateMfa = opts.initiateMfa !== false;
  if (initiateMfa && env.ENCRYPTION_KEY) {
    const active = await peekActiveRememberMfaChallenge(env, { clock: opts.clock });
    if (active) {
      return {
        ok: false,
        mfaRequired: true,
        mfaInitiated: true,
        alreadyPending: true,
        code: REMEMBER_MFA_REQUIRED,
        maskedPhone: active.maskedPhone,
        expiresAt: active.expiresAt,
        smsExpiresAt: active.smsExpiresAt,
        error: 'Remember SMS MFA challenge already pending',
      };
    }
  }
  const fetchImpl = opts.fetchImpl ?? rememberFetch(env);
  try {
    const token = await mintRememberToken(env, { fetchImpl });
    await writePlatformSession(
      { SESSIONS: env.SESSIONS, ENCRYPTION_KEY: env.ENCRYPTION_KEY },
      'remember',
      token,
      REMEMBER_SESSION_TTL_S
    );
    return { ok: true, key: AUTH_REMEMBER_KEY, length: token.length };
  } catch (error) {
    if (error instanceof RememberMfaRequiredError) {
      return handleMfaRequiredError(env, error, {
        fetchImpl,
        initiateMfa,
        clock: opts.clock,
        notify: opts.notify,
      });
    }
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * @param {RememberEnv} env
 * @param {RememberMfaRequiredError} error
 * @param {{
 *   fetchImpl: typeof fetch;
 *   initiateMfa: boolean;
 *   clock?: () => number;
 *   notify?: (env: RememberEnv, text: string) => Promise<unknown>;
 * }} opts
 * @returns {Promise<{
 *   ok: false;
 *   error: string;
 *   code: string;
 *   mfaRequired: true;
 *   mfaInitiated: boolean;
 *   maskedPhone?: string | null;
 *   alreadyPending?: boolean;
 *   limitReached?: boolean;
 *   expiresAt?: string;
 *   smsExpiresAt?: string;
 * }>}
 */
async function handleMfaRequiredError(env, error, opts) {
  if (!opts.initiateMfa) {
    return {
      ok: false,
      mfaRequired: true,
      mfaInitiated: false,
      code: REMEMBER_MFA_REQUIRED,
      error:
        'Remember login requires SMS MFA verification; trigger POST /api/remember/refresh-session or Slack /mfa start',
    };
  }
  if (!env?.ENCRYPTION_KEY) {
    return {
      ok: false,
      mfaRequired: true,
      mfaInitiated: false,
      code: 'REMEMBER_MFA_NOT_CONFIGURED',
      error: 'Remember MFA requires ENCRYPTION_KEY',
    };
  }
  try {
    const mfaState = await initiateRememberMfa(env, error.mfa, {
      fetchImpl: opts.fetchImpl,
      clock: opts.clock,
      notify: opts.notify,
    });
    if (mfaState.limitReached) {
      return {
        ok: false,
        mfaRequired: true,
        mfaInitiated: false,
        limitReached: true,
        code: 'REMEMBER_MFA_SEND_LIMIT',
        error: mfaState.error ?? 'Daily Remember MFA SMS send limit reached',
      };
    }
    return {
      ok: false,
      mfaRequired: true,
      mfaInitiated: true,
      code: REMEMBER_MFA_REQUIRED,
      maskedPhone: mfaState.maskedPhone,
      alreadyPending: mfaState.alreadyPending,
      ...(mfaState.expiresAt ? { expiresAt: mfaState.expiresAt } : {}),
      ...(mfaState.smsExpiresAt ? { smsExpiresAt: mfaState.smsExpiresAt } : {}),
      error: error.message,
    };
  } catch (mfaError) {
    return {
      ok: false,
      mfaRequired: true,
      mfaInitiated: false,
      code: 'REMEMBER_MFA_SEND_FAILED',
      error: mfaError instanceof Error ? mfaError.message : String(mfaError),
    };
  }
}

/**
 * Run `fn` with the stored session token, logging in again when KV has none or Remember
 * answers 401 for the stored one. Defaults to `initiateMfa: false` so background syncs do not
 * send unsolicited 180s SMS codes or burn the daily limit.
 * @template T
 * @param {RememberEnv} env
 * @param {(token: string, fetchImpl: typeof fetch) => Promise<T>} fn
 * @param {{
 *   fetchImpl?: typeof fetch;
 *   initiateMfa?: boolean;
 *   clock?: () => number;
 *   notify?: (env: RememberEnv, text: string) => Promise<unknown>;
 * }} [opts]
 * @returns {Promise<T>}
 */
export async function withRememberToken(env, fn, opts = {}) {
  const fetchImpl = opts.fetchImpl ?? rememberFetch(env);
  const stored = await readPlatformSession(env, 'remember');
  if (stored) {
    try {
      return await fn(stored, fetchImpl);
    } catch (error) {
      if (!needsRelogin(error)) throw error;
    }
  }
  const refreshed = await refreshRememberSession(env, {
    fetchImpl,
    initiateMfa: opts.initiateMfa ?? false,
    clock: opts.clock,
    notify: opts.notify,
  });
  if (!refreshed.ok) {
    throw Object.assign(
      new Error(`Remember session refresh failed: ${refreshed.error}`),
      refreshed.code ? { code: refreshed.code } : {}
    );
  }
  const minted = await readPlatformSession(env, 'remember');
  if (!minted) throw new Error('No Remember session after refresh');
  return fn(minted, fetchImpl);
}

/**
 * Whether an error means the stored token is no longer valid, so a fresh login should be tried.
 * Remember answers an expired token with HTTP 200 and `code: "require_authorize"`, not 401.
 * @param {unknown} error
 * @returns {boolean}
 */
function needsRelogin(error) {
  if (!(error instanceof RememberApiError)) return false;
  if (error.status === 401) return true;
  const body = /** @type {{ code?: unknown } | null} */ (error.body);
  const code = body && typeof body === 'object' ? body.code : undefined;
  return code === 'require_authorize' || code === 'unauthorized';
}
