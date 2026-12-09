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
  PushbulletSmsError,
  openPushbulletSmsInbox,
  waitForPushbulletRememberCode,
} from './pushbullet-sms.js';
import {
  REMEMBER_MFA_REQUIRED,
  RememberMfaRequiredError,
  completeRememberMfa,
  hasPendingRememberMfaChallenge,
  initiateRememberMfa,
  notifyRememberMfaChallenge,
  peekActiveRememberMfaChallenge,
  sanitizeUpstreamMessage,
  tryCompletePendingChallengeWithPushbullet,
  updatePendingChallengeBaseline,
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
 * @typedef {{
 *   timeoutMs?: number;
 *   intervalMs?: number;
 *   requestTimeoutMs?: number;
 *   sleep?: (ms: number) => Promise<void>;
 * }} PushbulletWaitOptions
 *
 * @typedef {{
 *   ok: true;
 *   key: string;
 *   length: number;
 *   mfaCompleted?: boolean;
 *   mfaSource?: 'pushbullet';
 * }} RefreshRememberSuccess
 *
 * @typedef {{
 *   ok: false;
 *   error: string;
 *   code?: string;
 *   mfaRequired?: boolean;
 *   mfaInitiated?: boolean;
 *   maskedPhone?: string | null;
 *   alreadyPending?: boolean;
 *   limitReached?: boolean;
 *   expiresAt?: string;
 *   smsExpiresAt?: string;
 *   pushbulletFallbackReason?: string;
 *   autoVerifyFailed?: string;
 * }} RefreshRememberFailure
 *
 * Mint a Remember session and store it encrypted in KV. When Remember requires SMS MFA, triggers
 * (or reuses) an encrypted KV challenge and, when `PUSHBULLET_API_KEY` is configured, reads the
 * OTP via Pushbullet to complete verification unattended. Unattended callers pass
 * `initiateMfa: false` when Pushbullet is not configured so background runs never spam SMS codes.
 * @param {RememberEnv} env
 * @param {{
 *   fetchImpl?: typeof fetch;
 *   pushbulletFetchImpl?: typeof fetch;
 *   pushbulletWait?: PushbulletWaitOptions;
 *   initiateMfa?: boolean;
 *   autoVerifyPushbullet?: boolean;
 *   requireAutoVerify?: boolean;
 *   clock?: () => number;
 *   notify?: (env: RememberEnv, text: string) => Promise<unknown>;
 * }} [opts]
 * @returns {Promise<RefreshRememberSuccess | RefreshRememberFailure>}
 */
export async function refreshRememberSession(env, opts = {}) {
  if (typeof env?.SESSIONS?.get !== 'function' || typeof env?.SESSIONS?.put !== 'function') {
    return {
      ok: false,
      code: 'REMEMBER_MFA_NOT_CONFIGURED',
      error: 'SESSIONS KV binding with get/put is required',
    };
  }
  const initiateMfa = opts.initiateMfa !== false;
  if (env.ENCRYPTION_KEY) {
    const active = await peekActiveRememberMfaChallenge(env, { clock: opts.clock });
    if (active) {
      if (!initiateMfa) {
        return {
          ok: false,
          mfaRequired: true,
          mfaInitiated: false,
          alreadyPending: true,
          code: REMEMBER_MFA_REQUIRED,
          maskedPhone: active.maskedPhone,
          expiresAt: active.expiresAt,
          smsExpiresAt: active.smsExpiresAt,
          error: 'Remember SMS MFA challenge already pending',
        };
      }
      if (env.PUSHBULLET_API_KEY && opts.autoVerifyPushbullet !== false) {
        const completed = await resolvePendingChallengeViaPushbullet(env, active, opts);
        if (completed) return completed;
      }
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
        pushbulletFetchImpl: opts.pushbulletFetchImpl,
        pushbulletWait: opts.pushbulletWait,
        initiateMfa,
        autoVerifyPushbullet: opts.autoVerifyPushbullet,
        requireAutoVerify: opts.requireAutoVerify,
        clock: opts.clock,
        notify: opts.notify,
      });
    }
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * @param {RememberEnv} env
 * @param {{ maskedPhone: string | null; expiresAt: string; smsExpiresAt: string }} active
 * @param {{
 *   fetchImpl?: typeof fetch;
 *   pushbulletFetchImpl?: typeof fetch;
 *   pushbulletWait?: PushbulletWaitOptions;
 *   clock?: () => number;
 * }} opts
 * @returns {Promise<RefreshRememberSuccess | RefreshRememberFailure>}
 */
async function resolvePendingChallengeViaPushbullet(env, active, opts) {
  const attempt = await tryCompletePendingChallengeWithPushbullet(env, {
    fetchImpl: opts.fetchImpl,
    pushbulletFetchImpl: opts.pushbulletFetchImpl,
    requestTimeoutMs: opts.pushbulletWait?.requestTimeoutMs,
    clock: opts.clock,
  });
  if (attempt.status === 'completed') {
    return {
      ok: true,
      key: attempt.key,
      length: attempt.length,
      mfaCompleted: true,
      mfaSource: 'pushbullet',
    };
  }
  if (attempt.status === 'error' && attempt.challengeCleared) {
    return {
      ok: false,
      mfaRequired: true,
      mfaInitiated: false,
      code: attempt.code,
      error: attempt.error,
    };
  }
  return {
    ok: false,
    mfaRequired: true,
    mfaInitiated: true,
    alreadyPending: true,
    code: REMEMBER_MFA_REQUIRED,
    ...(attempt.status === 'error' ? { pushbulletFallbackReason: attempt.code } : {}),
    maskedPhone: active.maskedPhone,
    expiresAt: active.expiresAt,
    smsExpiresAt: active.smsExpiresAt,
    error: 'Remember SMS MFA challenge already pending',
  };
}

/**
 * @param {RememberEnv} env
 * @param {RememberMfaRequiredError} error
 * @param {{
 *   fetchImpl: typeof fetch;
 *   clock?: () => number;
 *   notify?: (env: RememberEnv, text: string) => Promise<unknown>;
 * }} opts
 * @param {string} [fallbackReason]
 * @returns {Promise<RefreshRememberFailure>}
 */
async function initiateManualMfa(env, error, opts, fallbackReason) {
  try {
    const mfaState = await initiateRememberMfa(env, error.mfa, {
      fetchImpl: opts.fetchImpl,
      clock: opts.clock,
      notify: opts.notify,
      fallbackReason,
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
      ...(fallbackReason ? { pushbulletFallbackReason: fallbackReason } : {}),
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
 * @param {RememberEnv} env
 * @param {RememberMfaRequiredError} error
 * @param {{
 *   fetchImpl: typeof fetch;
 *   pushbulletFetchImpl?: typeof fetch;
 *   pushbulletWait?: PushbulletWaitOptions;
 *   initiateMfa: boolean;
 *   autoVerifyPushbullet?: boolean;
 *   requireAutoVerify?: boolean;
 *   clock?: () => number;
 *   notify?: (env: RememberEnv, text: string) => Promise<unknown>;
 * }} opts
 * @returns {Promise<RefreshRememberSuccess | RefreshRememberFailure>}
 */
async function runPushbulletMfaFlow(env, error, opts) {
  /** @type {import('./pushbullet-sms.js').PushbulletSmsInbox | null} */
  let inbox = null;
  /** @type {string | undefined} */
  let preflightReason;
  try {
    inbox = await openPushbulletSmsInbox(env, {
      fetchImpl: opts.pushbulletFetchImpl,
      requestTimeoutMs: opts.pushbulletWait?.requestTimeoutMs,
    });
  } catch (pbError) {
    preflightReason =
      pbError instanceof PushbulletSmsError ? pbError.code : 'PUSHBULLET_UNAVAILABLE';
    if (opts.requireAutoVerify) {
      return {
        ok: false,
        mfaRequired: true,
        mfaInitiated: false,
        code: preflightReason,
        error:
          pbError instanceof Error
            ? pbError.message
            : 'Pushbullet preflight failed; Remember SMS was not sent',
      };
    }
  }

  if (!inbox) {
    return initiateManualMfa(env, error, opts, preflightReason);
  }

  let mfaState;
  try {
    mfaState = await initiateRememberMfa(env, error.mfa, {
      fetchImpl: opts.fetchImpl,
      clock: opts.clock,
      notify: opts.notify,
      deferNotify: true,
      pushbulletBaselineIds: inbox.snapshotSeen(),
    });
  } catch (mfaError) {
    return {
      ok: false,
      mfaRequired: true,
      mfaInitiated: false,
      code: 'REMEMBER_MFA_SEND_FAILED',
      error: mfaError instanceof Error ? mfaError.message : String(mfaError),
    };
  }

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
  if (mfaState.alreadyPending) {
    return resolvePendingChallengeViaPushbullet(
      env,
      {
        maskedPhone: mfaState.maskedPhone,
        expiresAt: mfaState.expiresAt ?? '',
        smsExpiresAt: mfaState.smsExpiresAt ?? '',
      },
      opts
    );
  }

  const nowFn = opts.clock ?? Date.now;
  const waited = await waitForPushbulletRememberCode(inbox, {
    sentAt: mfaState.sentAt ?? nowFn(),
    clock: opts.clock,
    ...opts.pushbulletWait,
  });

  if (!waited.ok) {
    await notifyRememberMfaChallenge(
      env,
      {
        maskedPhone: mfaState.maskedPhone,
        expiresAt: mfaState.expiresAt,
        smsExpiresAt: mfaState.smsExpiresAt,
        fallbackReason: waited.reason,
      },
      { notify: opts.notify }
    );
    return {
      ok: false,
      mfaRequired: true,
      mfaInitiated: true,
      code: REMEMBER_MFA_REQUIRED,
      pushbulletFallbackReason: waited.reason,
      maskedPhone: mfaState.maskedPhone,
      alreadyPending: mfaState.alreadyPending,
      ...(mfaState.expiresAt ? { expiresAt: mfaState.expiresAt } : {}),
      ...(mfaState.smsExpiresAt ? { smsExpiresAt: mfaState.smsExpiresAt } : {}),
      error: error.message,
    };
  }

  const verified = await completeRememberMfa(env, waited.code, {
    fetchImpl: opts.fetchImpl,
    clock: opts.clock,
  });
  if (verified.ok) {
    return {
      ok: true,
      key: verified.key,
      length: verified.length,
      mfaCompleted: true,
      mfaSource: 'pushbullet',
    };
  }

  const stillPending = await hasPendingRememberMfaChallenge(env);
  if (!stillPending) {
    return {
      ok: false,
      mfaRequired: true,
      mfaInitiated: false,
      code: verified.code,
      error: verified.error,
    };
  }

  if (verified.rejected) {
    await updatePendingChallengeBaseline(env, inbox.snapshotSeen(), nowFn());
  }

  await notifyRememberMfaChallenge(
    env,
    {
      maskedPhone: mfaState.maskedPhone,
      expiresAt: mfaState.expiresAt,
      smsExpiresAt: mfaState.smsExpiresAt,
      fallbackReason: verified.code,
    },
    { notify: opts.notify }
  );
  return {
    ok: false,
    mfaRequired: true,
    mfaInitiated: true,
    code: REMEMBER_MFA_REQUIRED,
    autoVerifyFailed: verified.code,
    pushbulletFallbackReason: verified.code,
    maskedPhone: mfaState.maskedPhone,
    alreadyPending: false,
    ...(mfaState.expiresAt ? { expiresAt: mfaState.expiresAt } : {}),
    ...(mfaState.smsExpiresAt ? { smsExpiresAt: mfaState.smsExpiresAt } : {}),
    error: verified.error,
  };
}

/**
 * @param {RememberEnv} env
 * @param {RememberMfaRequiredError} error
 * @param {{
 *   fetchImpl: typeof fetch;
 *   pushbulletFetchImpl?: typeof fetch;
 *   pushbulletWait?: PushbulletWaitOptions;
 *   initiateMfa: boolean;
 *   autoVerifyPushbullet?: boolean;
 *   requireAutoVerify?: boolean;
 *   clock?: () => number;
 *   notify?: (env: RememberEnv, text: string) => Promise<unknown>;
 * }} opts
 * @returns {Promise<RefreshRememberSuccess | RefreshRememberFailure>}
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
  if (env.PUSHBULLET_API_KEY && opts.autoVerifyPushbullet !== false) {
    return runPushbulletMfaFlow(env, error, opts);
  }
  return initiateManualMfa(env, error, opts);
}

/**
 * Run `fn` with the stored session token, logging in again when KV has none or Remember
 * answers 401 for the stored one. When `PUSHBULLET_API_KEY` and `ENCRYPTION_KEY` are both
 * configured, unattended calls automatically attempt Pushbullet SMS MFA verification (guarding
 * against unsolicited SMS sends via Pushbullet preflight). Without Pushbullet, `initiateMfa`
 * defaults to `false` so background syncs do not burn the daily SMS limit.
 * @template T
 * @param {RememberEnv} env
 * @param {(token: string, fetchImpl: typeof fetch) => Promise<T>} fn
 * @param {{
 *   fetchImpl?: typeof fetch;
 *   pushbulletFetchImpl?: typeof fetch;
 *   pushbulletWait?: PushbulletWaitOptions;
 *   initiateMfa?: boolean;
 *   autoVerifyPushbullet?: boolean;
 *   requireAutoVerify?: boolean;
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
  const autoInitiate =
    opts.initiateMfa === undefined && Boolean(env?.PUSHBULLET_API_KEY && env?.ENCRYPTION_KEY);
  const refreshed = await refreshRememberSession(env, {
    fetchImpl,
    pushbulletFetchImpl: opts.pushbulletFetchImpl,
    pushbulletWait: opts.pushbulletWait,
    autoVerifyPushbullet: opts.autoVerifyPushbullet,
    initiateMfa: opts.initiateMfa ?? autoInitiate,
    requireAutoVerify: opts.requireAutoVerify ?? autoInitiate,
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
