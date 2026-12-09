/**
 * @fileoverview Automated SMS MFA handshake for Remember logins that return `data.mfa.required`.
 * Stores the active verification token encrypted at `remember:mfa:challenge` in KV (outside
 * `auth:` so status endpoints stay unaffected), enforces daily SMS send and per-challenge OTP
 * verification caps, notifies Slack once per challenge window, and verifies codes via
 * POST /auths/login/mfa without throwing.
 * @module services/remember/remember-mfa
 */
import { decrypt, encrypt } from '@resume/shared/crypto';
import { sendSlackNotification } from '../notifications.js';
import { writePlatformSession } from '../platform-session.js';
import {
  AUTH_REMEMBER_KEY,
  REMEMBER_API_URL,
  REMEMBER_SESSION_TTL_S,
  REMEMBER_WEB_URL,
  parseJson,
  rememberAuthHeaders,
} from './remember-api.js';
import { rememberFetch } from './remember-fetch.js';
import {
  CLOCK_SKEW_S,
  MAX_BASELINE_IDS_PER_DEVICE,
  PushbulletSmsError,
  openPushbulletSmsInbox,
} from './pushbullet-sms.js';

export const REMEMBER_MFA_REQUIRED = 'REMEMBER_MFA_REQUIRED';
export const REMEMBER_MFA_CHALLENGE_KEY = 'remember:mfa:challenge';
export const REMEMBER_MFA_SEND_KEY_PREFIX = 'remember:mfa:sends:';
export const MAX_REMEMBER_MFA_SENDS_PER_DAY = 4;
export const MAX_REMEMBER_MFA_VERIFY_ATTEMPTS = 5;

const SEND_KEY_TTL_S = 2 * 24 * 60 * 60;
const CHALLENGE_REUSE_BUFFER_MS = 30_000;
const DEFAULT_TOKEN_TTL_S = 1800;
const DEFAULT_SMS_TTL_S = 180;
const MAX_UPSTREAM_MESSAGE_CHARS = 160;
const CODE_PATTERN = /^\d{4,8}$/;

/**
 * @typedef {{
 *   get: Function;
 *   put: Function;
 *   delete?: Function;
 * }} RememberMfaKv
 *
 * @typedef {{
 *   required?: boolean;
 *   verification_token?: string;
 *   issued_at?: string;
 *   expires_in?: number;
 * }} RememberLoginMfa
 *
 * @typedef {{
 *   verificationToken: string;
 *   maskedPhone: string | null;
 *   sentAt: number;
 *   smsExpiresAt: number;
 *   tokenExpiresAt: number;
 *   attempts: number;
 *   pushbulletBaselineIds?: Record<string, string[]>;
 * }} RememberMfaChallenge
 *
 * @typedef {{
 *   REMEMBER_DEVICE_ID?: string;
 *   REMEMBER_BROWSER_ACCOUNT_ID?: string;
 *   REMEMBER_BROWSER_API_TOKEN?: string;
 *   PUSHBULLET_API_KEY?: string;
 *   ENCRYPTION_KEY?: string;
 *   SESSIONS?: RememberMfaKv;
 *   JOB_DB?: import('../notifications.js').NotificationEnv['JOB_DB'];
 *   SLACK_WEBHOOK_URL?: string;
 *   SLACK_BOT_TOKEN?: string;
 *   SLACK_CHANNEL_ID?: string;
 *   AUTOMATION_WEBHOOK_URL?: string;
 *   WEBHOOK_URL?: string;
 *   [key: string]: unknown;
 * }} RememberMfaEnv
 */

export class RememberMfaRequiredError extends Error {
  /**
   * @param {RememberLoginMfa} mfa
   */
  constructor(mfa) {
    super('Remember login requires SMS MFA verification');
    this.name = 'RememberMfaRequiredError';
    this.code = REMEMBER_MFA_REQUIRED;
    /** @type {RememberLoginMfa} */
    this.mfa = mfa;
  }
}

/**
 * @param {unknown} message
 * @returns {string}
 */
export function sanitizeUpstreamMessage(message) {
  if (typeof message !== 'string') return '';
  return [...message]
    .map((ch) => {
      const code = ch.charCodeAt(0);
      return code < 32 || code === 127 ? ' ' : ch;
    })
    .join('')
    .trim()
    .slice(0, MAX_UPSTREAM_MESSAGE_CHARS);
}

/**
 * @param {RememberMfaEnv} env
 * @param {string} text
 * @returns {Promise<unknown>}
 */
async function defaultNotify(env, text) {
  if (!env?.JOB_DB || !env?.SESSIONS) return { sent: false };
  return sendSlackNotification(
    /** @type {import('../notifications.js').NotificationEnv} */ (/** @type {unknown} */ (env)),
    { text }
  );
}

/**
 * @param {RememberMfaEnv} env
 * @returns {Promise<void>}
 */
async function safeDeletePendingChallenge(env) {
  try {
    if (typeof env?.SESSIONS?.delete === 'function') {
      await env.SESSIONS.delete(REMEMBER_MFA_CHALLENGE_KEY);
    } else if (typeof env?.SESSIONS?.put === 'function') {
      await env.SESSIONS.put(REMEMBER_MFA_CHALLENGE_KEY, '', { expirationTtl: 60 });
    }
  } catch (error) {
    console.warn(
      '[remember-mfa] failed to clear pending challenge:',
      error instanceof Error ? error.message : String(error)
    );
  }
}

/**
 * @param {unknown} raw
 * @returns {Record<string, string[]> | undefined}
 */
function sanitizeBaselineIds(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  /** @type {Record<string, string[]>} */
  const out = {};
  let count = 0;
  for (const [deviceId, ids] of Object.entries(raw)) {
    if (!deviceId || !Array.isArray(ids)) continue;
    out[deviceId] = ids
      .filter((id) => typeof id === 'string' && id.length > 0)
      .slice(0, MAX_BASELINE_IDS_PER_DEVICE);
    count += 1;
  }
  return count > 0 ? out : undefined;
}

/**
 * Merge newly seen Pushbullet message IDs in front of existing baseline IDs, deduplicated and
 * capped at MAX_BASELINE_IDS_PER_DEVICE per device.
 * @param {Record<string, string[]> | undefined} existing
 * @param {Record<string, string[]>} incoming
 * @returns {Record<string, string[]> | undefined}
 */
function mergeBaselineIds(existing, incoming) {
  const cleanIncoming = sanitizeBaselineIds(incoming) ?? {};
  const cleanExisting = sanitizeBaselineIds(existing) ?? {};
  /** @type {Record<string, string[]>} */
  const merged = {};
  const deviceIds = new Set([...Object.keys(cleanIncoming), ...Object.keys(cleanExisting)]);
  for (const deviceId of deviceIds) {
    const combined = [...(cleanIncoming[deviceId] ?? []), ...(cleanExisting[deviceId] ?? [])];
    merged[deviceId] = Array.from(new Set(combined)).slice(0, MAX_BASELINE_IDS_PER_DEVICE);
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

/**
 * Update stored Pushbullet baseline message IDs on an active challenge so rejected SMS IDs are not
 * resubmitted and counted repeatedly toward MAX_REMEMBER_MFA_VERIFY_ATTEMPTS.
 * @param {RememberMfaEnv} env
 * @param {Record<string, string[]>} baselineIds
 * @param {number} [now]
 * @returns {Promise<boolean>}
 */
export async function updatePendingChallengeBaseline(env, baselineIds, now = Date.now()) {
  const challenge = await readPendingChallenge(env);
  if (!challenge || challenge.tokenExpiresAt <= now) {
    return false;
  }
  const merged = mergeBaselineIds(challenge.pushbulletBaselineIds, baselineIds);
  if (!merged) return false;
  const remainingTtlS = Math.max(60, Math.ceil((challenge.tokenExpiresAt - now) / 1000));
  try {
    await savePendingChallenge(env, { ...challenge, pushbulletBaselineIds: merged }, remainingTtlS);
    return true;
  } catch (error) {
    console.warn(
      '[remember-mfa] failed to update Pushbullet baseline IDs:',
      error instanceof Error ? error.message : String(error)
    );
    return false;
  }
}

/**
 * @param {RememberMfaEnv} env
 * @returns {Promise<RememberMfaChallenge | null>}
 */
async function readPendingChallenge(env) {
  const get = env?.SESSIONS?.get;
  if (typeof get !== 'function') return null;
  let stored;
  try {
    stored = await get.call(env.SESSIONS, REMEMBER_MFA_CHALLENGE_KEY);
  } catch {
    return null;
  }
  if (typeof stored !== 'string' || stored.length === 0) return null;
  try {
    const raw = await decrypt(stored, env);
    const parsed = parseJson(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof parsed.verificationToken === 'string' &&
      parsed.verificationToken.length > 0 &&
      typeof parsed.tokenExpiresAt === 'number'
    ) {
      const pushbulletBaselineIds = sanitizeBaselineIds(parsed.pushbulletBaselineIds);
      return {
        verificationToken: parsed.verificationToken,
        maskedPhone: typeof parsed.maskedPhone === 'string' ? parsed.maskedPhone : null,
        sentAt: typeof parsed.sentAt === 'number' ? parsed.sentAt : 0,
        smsExpiresAt: typeof parsed.smsExpiresAt === 'number' ? parsed.smsExpiresAt : 0,
        tokenExpiresAt: parsed.tokenExpiresAt,
        attempts: typeof parsed.attempts === 'number' && parsed.attempts >= 0 ? parsed.attempts : 0,
        ...(pushbulletBaselineIds ? { pushbulletBaselineIds } : {}),
      };
    }
  } catch {
    // Corrupt or rotated-key ciphertext cannot be recovered; remove it so a fresh login works.
  }
  await safeDeletePendingChallenge(env);
  return null;
}

/**
 * @param {RememberMfaEnv} env
 * @param {RememberMfaChallenge} challenge
 * @param {number} ttlSeconds
 * @returns {Promise<void>}
 */
async function savePendingChallenge(env, challenge, ttlSeconds) {
  const ciphertext = await encrypt(JSON.stringify(challenge), env);
  await env.SESSIONS?.put(REMEMBER_MFA_CHALLENGE_KEY, ciphertext, { expirationTtl: ttlSeconds });
}

/**
 * @param {RememberMfaKv} kv
 * @param {number} now
 * @returns {Promise<boolean>}
 */
async function reserveSendSlot(kv, now) {
  const key = `${REMEMBER_MFA_SEND_KEY_PREFIX}${new Date(now).toISOString().slice(0, 10)}`;
  const used = Number(await kv.get(key)) || 0;
  if (used >= MAX_REMEMBER_MFA_SENDS_PER_DAY) return false;
  await kv.put(key, String(used + 1), { expirationTtl: SEND_KEY_TTL_S });
  return true;
}

/**
 * Roll back one daily send slot when Remember returned an explicit non-delivery failure response.
 * @param {RememberMfaKv} kv
 * @param {number} now
 * @returns {Promise<void>}
 */
async function releaseSendSlot(kv, now) {
  const key = `${REMEMBER_MFA_SEND_KEY_PREFIX}${new Date(now).toISOString().slice(0, 10)}`;
  try {
    const used = Number(await kv.get(key)) || 0;
    if (used <= 0) return;
    await kv.put(key, String(used - 1), { expirationTtl: SEND_KEY_TTL_S });
  } catch (error) {
    console.warn(
      '[remember-mfa] failed to roll back send slot:',
      error instanceof Error ? error.message : String(error)
    );
  }
}

/**
 * Check whether any encrypted pending Remember MFA challenge exists in KV without exposing secrets.
 * @param {RememberMfaEnv} env
 * @returns {Promise<boolean>}
 */
export async function hasPendingRememberMfaChallenge(env) {
  return (await readPendingChallenge(env)) !== null;
}

/**
 * @param {{ maskedPhone: string | null; tokenExpiresAt: number; smsExpiresAt: number; fallbackReason?: string }} challenge
 * @returns {string}
 */
function buildSlackMfaMessage({ maskedPhone, tokenExpiresAt, smsExpiresAt, fallbackReason }) {
  const phoneLabel = maskedPhone ? ` (${maskedPhone})` : '';
  const smsDeadline = new Date(smsExpiresAt).toISOString();
  const tokenDeadline = new Date(tokenExpiresAt).toISOString();
  const lines = [
    `[Remember] 2단계 인증(SMS OTP)${phoneLabel} 코드가 발송되었습니다.`,
    '- 인증 완료 방법: Slack에서 `/mfa <6자리코드>` 답장 또는 `verify_remember_mfa` MCP 호출',
    `- SMS 유효: ${smsDeadline} | 챌린지 만료: ${tokenDeadline}`,
  ];
  const cleanReason = sanitizeUpstreamMessage(fallbackReason);
  if (cleanReason) {
    lines.push(`- Pushbullet 자동 인증 전환 사유: ${cleanReason}`);
  }
  return lines.join('\n');
}

/**
 * Send one Slack notification for a pending Remember MFA challenge. Never throws.
 * @param {RememberMfaEnv} env
 * @param {{
 *   maskedPhone: string | null;
 *   expiresAt?: string;
 *   smsExpiresAt?: string;
 *   fallbackReason?: string;
 * }} summary
 * @param {{ notify?: (env: RememberMfaEnv, text: string) => Promise<unknown> }} [opts]
 * @returns {Promise<boolean>}
 */
export async function notifyRememberMfaChallenge(env, summary, opts = {}) {
  const notify = opts.notify ?? defaultNotify;
  const tokenExpiresAt = summary.expiresAt ? Date.parse(summary.expiresAt) : Date.now();
  const smsExpiresAt = summary.smsExpiresAt ? Date.parse(summary.smsExpiresAt) : tokenExpiresAt;
  try {
    await notify(
      env,
      buildSlackMfaMessage({
        maskedPhone: summary.maskedPhone ?? null,
        tokenExpiresAt: Number.isFinite(tokenExpiresAt) ? tokenExpiresAt : Date.now(),
        smsExpiresAt: Number.isFinite(smsExpiresAt) ? smsExpiresAt : Date.now(),
        fallbackReason: summary.fallbackReason,
      })
    );
    return true;
  } catch (error) {
    console.warn(
      '[remember-mfa] Slack notification failed:',
      error instanceof Error ? error.message : String(error)
    );
    return false;
  }
}

/**
 * Check whether an unexpired active SMS MFA challenge already exists in KV without logging in
 * or modifying KV state.
 * @param {RememberMfaEnv} env
 * @param {{ clock?: () => number }} [opts]
 * @returns {Promise<{ maskedPhone: string | null; expiresAt: string; smsExpiresAt: string } | null>}
 */
export async function peekActiveRememberMfaChallenge(env, opts = {}) {
  const clock = opts.clock ?? Date.now;
  const now = clock();
  const existing = await readPendingChallenge(env);
  if (
    existing &&
    existing.tokenExpiresAt > now + CHALLENGE_REUSE_BUFFER_MS &&
    existing.smsExpiresAt > now + CHALLENGE_REUSE_BUFFER_MS
  ) {
    return {
      maskedPhone: existing.maskedPhone,
      expiresAt: new Date(existing.tokenExpiresAt).toISOString(),
      smsExpiresAt: new Date(existing.smsExpiresAt).toISOString(),
    };
  }
  return null;
}

/**
 * Trigger the Remember SMS OTP send for an active login MFA verification_token through `rememberFetch`.
 * @param {RememberMfaEnv} env
 * @param {string} verificationToken
 * @param {{ fetchImpl?: typeof fetch }} [opts]
 * @returns {Promise<{ maskedPhone: string | null; expiresIn: number; sentAt: string | null }>}
 */
export async function requestRememberMfaSms(env, verificationToken, opts = {}) {
  const fetchImpl = opts.fetchImpl ?? rememberFetch(env);
  const response = await fetchImpl(`${REMEMBER_API_URL}/sessions/mfa/sms`, {
    method: 'POST',
    headers: rememberAuthHeaders(env?.REMEMBER_DEVICE_ID, `${REMEMBER_WEB_URL}/login`),
    body: JSON.stringify({ verification_token: verificationToken }),
  });
  const payload = parseJson(await response.text());
  if (!response.ok || payload?.code !== 'ok') {
    const detail = sanitizeUpstreamMessage(payload?.message);
    const suffix = detail ? `: ${detail}` : '';
    throw Object.assign(
      new Error(
        `Remember MFA SMS request failed (${response.status} ${payload?.code ?? ''})${suffix}`
      ),
      { explicitFailure: true }
    );
  }
  const cert = payload?.data?.certification;
  return {
    maskedPhone: typeof cert?.masked_phone === 'string' ? cert.masked_phone : null,
    expiresIn:
      Number.isFinite(Number(cert?.expires_in)) && Number(cert?.expires_in) > 0
        ? Number(cert.expires_in)
        : DEFAULT_SMS_TTL_S,
    sentAt: typeof cert?.sent_at === 'string' ? cert.sent_at : null,
  };
}

/**
 * Send one SMS MFA challenge and store the encrypted verification token in KV. Reuses an
 * unexpired active challenge so cron/repeated refreshes do not spam SMS codes.
 * @param {RememberMfaEnv} env
 * @param {RememberLoginMfa} mfa
 * @param {{
 *   fetchImpl?: typeof fetch;
 *   clock?: () => number;
 *   notify?: (env: RememberMfaEnv, text: string) => Promise<unknown>;
 *   deferNotify?: boolean;
 *   pushbulletBaselineIds?: Record<string, string[]>;
 *   fallbackReason?: string;
 * }} [opts]
 * @returns {Promise<{
 *   sent: boolean;
 *   alreadyPending: boolean;
 *   limitReached: boolean;
 *   maskedPhone: string | null;
 *   sentAt?: number;
 *   expiresAt?: string;
 *   smsExpiresAt?: string;
 *   error?: string;
 * }>}
 */
export async function initiateRememberMfa(env, mfa, opts = {}) {
  const { fetchImpl = rememberFetch(env), clock = Date.now, notify = defaultNotify } = opts;
  const verificationToken = mfa?.verification_token;
  if (typeof verificationToken !== 'string' || !verificationToken) {
    throw new Error('Remember MFA initiation requires a verification_token');
  }
  if (!env?.SESSIONS || !env?.ENCRYPTION_KEY) {
    throw new Error('Remember MFA initiation requires SESSIONS KV and ENCRYPTION_KEY');
  }

  const now = clock();
  const active = await peekActiveRememberMfaChallenge(env, { clock: () => now });
  if (active) {
    return {
      sent: false,
      alreadyPending: true,
      limitReached: false,
      maskedPhone: active.maskedPhone,
      expiresAt: active.expiresAt,
      smsExpiresAt: active.smsExpiresAt,
    };
  }

  if (!(await reserveSendSlot(env.SESSIONS, now))) {
    return {
      sent: false,
      alreadyPending: false,
      limitReached: true,
      maskedPhone: null,
      error: `Daily Remember MFA SMS send limit (${MAX_REMEMBER_MFA_SENDS_PER_DAY}) reached`,
    };
  }

  /** @type {{ maskedPhone: string | null; expiresIn: number; sentAt: string | null }} */
  let sms;
  try {
    sms = await requestRememberMfaSms(env, verificationToken, { fetchImpl });
  } catch (error) {
    if (/** @type {{ explicitFailure?: boolean } | null} */ (error)?.explicitFailure === true) {
      await releaseSendSlot(env.SESSIONS, now);
    }
    throw error;
  }
  const rawTokenTtlS = Number(mfa.expires_in);
  const tokenTtlS = Math.max(
    60,
    Math.min(
      Number.isFinite(rawTokenTtlS) && rawTokenTtlS > 0 ? rawTokenTtlS : DEFAULT_TOKEN_TTL_S,
      DEFAULT_TOKEN_TTL_S
    )
  );
  const tokenExpiresAt = now + tokenTtlS * 1000;
  const smsExpiresAt = Math.min(tokenExpiresAt, now + sms.expiresIn * 1000);
  const baseline = sanitizeBaselineIds(opts.pushbulletBaselineIds);
  /** @type {RememberMfaChallenge} */
  const challenge = {
    verificationToken,
    maskedPhone: sms.maskedPhone,
    sentAt: now,
    smsExpiresAt,
    tokenExpiresAt,
    attempts: 0,
    ...(baseline ? { pushbulletBaselineIds: baseline } : {}),
  };
  await savePendingChallenge(env, challenge, tokenTtlS);

  const expiresAt = new Date(tokenExpiresAt).toISOString();
  const smsExpiresAtIso = new Date(smsExpiresAt).toISOString();
  if (!opts.deferNotify) {
    await notifyRememberMfaChallenge(
      env,
      {
        maskedPhone: sms.maskedPhone,
        expiresAt,
        smsExpiresAt: smsExpiresAtIso,
        fallbackReason: opts.fallbackReason,
      },
      { notify }
    );
  }

  return {
    sent: true,
    alreadyPending: false,
    limitReached: false,
    maskedPhone: sms.maskedPhone,
    sentAt: now,
    expiresAt,
    smsExpiresAt: smsExpiresAtIso,
  };
}

/**
 * @param {unknown} payload
 * @returns {string | null}
 */
function extractSessionToken(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const data = /** @type {Record<string, unknown>} */ (payload).data;
  if (!data || typeof data !== 'object') return null;
  const dataObj = /** @type {Record<string, unknown>} */ (data);
  const device = dataObj.device;
  if (device && typeof device === 'object') {
    const devToken = /** @type {Record<string, unknown>} */ (device).token;
    if (typeof devToken === 'string' && devToken.length > 0) return devToken;
  }
  if (typeof dataObj.token === 'string' && dataObj.token.length > 0) return dataObj.token;
  return null;
}

/**
 * @param {unknown} payload
 * @returns {boolean}
 */
function shouldClearChallengeOnVerifyError(payload) {
  if (!payload || typeof payload !== 'object') return false;
  const obj = /** @type {{ code?: unknown; errors?: Record<string, unknown> }} */ (payload);
  return (
    obj.code === 'mfa_token_invalid' ||
    (obj.code === 'conflict' && Boolean(obj.errors?.['user.status']))
  );
}

/**
 * @param {RememberMfaEnv} env
 * @param {RememberMfaChallenge} challenge
 * @param {number} now
 * @returns {Promise<boolean>} true if attempt budget is still available, false when exhausted
 */
async function recordFailedVerifyAttempt(env, challenge, now) {
  const nextAttempts = challenge.attempts + 1;
  if (nextAttempts >= MAX_REMEMBER_MFA_VERIFY_ATTEMPTS) {
    await safeDeletePendingChallenge(env);
    return false;
  }
  const remainingTtlS = Math.max(60, Math.ceil((challenge.tokenExpiresAt - now) / 1000));
  try {
    await savePendingChallenge(env, { ...challenge, attempts: nextAttempts }, remainingTtlS);
  } catch (error) {
    console.warn(
      '[remember-mfa] failed to record verification attempt:',
      error instanceof Error ? error.message : String(error)
    );
  }
  return true;
}

/**
 * Complete a pending Remember SMS MFA challenge using the user-provided OTP code and store the
 * resulting `Token token=...` credential in KV (`auth:remember`). Never throws and never logs or
 * echoes OTP codes.
 * @param {RememberMfaEnv} env
 * @param {string} rawCode
 * @param {{ fetchImpl?: typeof fetch; clock?: () => number }} [opts]
 * @returns {Promise<
 *   | { ok: true; key: string; length: number }
 *   | {
 *       ok: false;
 *       code: string;
 *       error: string;
 *       upstreamStatus?: number;
 *       rejected?: boolean;
 *       challengeCleared?: boolean;
 *     }
 * >}
 */
export async function completeRememberMfa(env, rawCode, opts = {}) {
  const code = typeof rawCode === 'string' ? rawCode.trim() : '';
  if (!CODE_PATTERN.test(code)) {
    return {
      ok: false,
      code: 'REMEMBER_MFA_INVALID_CODE',
      error: 'Verification code must be 4-8 digits',
    };
  }
  if (
    !env?.SESSIONS ||
    typeof env.SESSIONS.get !== 'function' ||
    typeof env.SESSIONS.put !== 'function' ||
    !env?.ENCRYPTION_KEY ||
    !env?.REMEMBER_DEVICE_ID
  ) {
    return {
      ok: false,
      code: 'REMEMBER_MFA_NOT_CONFIGURED',
      error: 'Remember MFA requires SESSIONS KV, ENCRYPTION_KEY, and REMEMBER_DEVICE_ID',
    };
  }

  const clock = opts.clock ?? Date.now;
  const now = clock();
  const challenge = await readPendingChallenge(env);
  if (!challenge) {
    return {
      ok: false,
      code: 'REMEMBER_MFA_NO_CHALLENGE',
      error: 'No pending Remember MFA challenge; trigger POST /api/remember/refresh-session first',
    };
  }
  if (challenge.tokenExpiresAt <= now) {
    await safeDeletePendingChallenge(env);
    return {
      ok: false,
      code: 'REMEMBER_MFA_EXPIRED',
      error: 'Pending Remember MFA challenge expired; request a new refresh',
    };
  }

  const fetchImpl = opts.fetchImpl ?? rememberFetch(env);
  /** @type {Response} */
  let response;
  /** @type {string} */
  let responseText;
  try {
    response = await fetchImpl(`${REMEMBER_WEB_URL}/auths/login/mfa`, {
      method: 'POST',
      headers: rememberAuthHeaders(env.REMEMBER_DEVICE_ID, `${REMEMBER_WEB_URL}/login`),
      body: JSON.stringify({
        verification_token: challenge.verificationToken,
        code,
      }),
    });
    responseText = await response.text();
  } catch (error) {
    const errCode = /** @type {{ code?: unknown } | null} */ (error)?.code;
    return {
      ok: false,
      code: typeof errCode === 'string' ? errCode : 'REMEMBER_MFA_REQUEST_FAILED',
      error: error instanceof Error ? error.message : String(error),
    };
  }

  const payload = parseJson(responseText);
  if (!response.ok || payload?.code !== 'ok') {
    const serverCode = typeof payload?.code === 'string' && payload.code ? payload.code : '';
    const isExplicitRejection =
      response.status < 500 && (response.status >= 400 || serverCode.length > 0);
    let challengeCleared = false;
    if (shouldClearChallengeOnVerifyError(payload)) {
      await safeDeletePendingChallenge(env);
      challengeCleared = true;
    } else if (isExplicitRejection && !(await recordFailedVerifyAttempt(env, challenge, clock()))) {
      return {
        ok: false,
        code: 'REMEMBER_MFA_MAX_ATTEMPTS',
        error: 'Maximum Remember MFA verification attempts exceeded; trigger a new refresh',
        upstreamStatus: response.status,
        rejected: true,
        challengeCleared: true,
      };
    }
    const reportedCode = serverCode || 'REMEMBER_MFA_VERIFY_FAILED';
    const detail = sanitizeUpstreamMessage(payload?.message);
    const suffix = detail ? `: ${detail}` : '';
    return {
      ok: false,
      code: reportedCode,
      error: `Remember MFA verification failed (${response.status} ${reportedCode})${suffix}`,
      upstreamStatus: response.status,
      rejected: isExplicitRejection,
      challengeCleared,
    };
  }

  const token = extractSessionToken(payload);
  if (!token) {
    const dataKeys =
      payload?.data && typeof payload.data === 'object' ? Object.keys(payload.data) : [];
    return {
      ok: false,
      code: 'REMEMBER_MFA_NO_TOKEN',
      error: `Remember MFA verification returned no token (data keys: ${dataKeys.join(', ') || 'none'})`,
    };
  }

  try {
    await writePlatformSession(
      { SESSIONS: env.SESSIONS, ENCRYPTION_KEY: env.ENCRYPTION_KEY },
      'remember',
      token,
      REMEMBER_SESSION_TTL_S
    );
  } catch (error) {
    return {
      ok: false,
      code: 'REMEMBER_MFA_SESSION_SAVE_FAILED',
      error: error instanceof Error ? error.message : String(error),
    };
  }

  await safeDeletePendingChallenge(env);
  return { ok: true, key: AUTH_REMEMBER_KEY, length: token.length };
}

/**
 * Check Pushbullet once for an SMS arriving after an existing pending Remember MFA challenge and
 * verify it without sending another SMS. Never throws or leaks internal challenge fields.
 * @param {RememberMfaEnv} env
 * @param {{
 *   fetchImpl?: typeof fetch;
 *   pushbulletFetchImpl?: typeof fetch;
 *   requestTimeoutMs?: number;
 *   clock?: () => number;
 * }} [opts]
 * @returns {Promise<
 *   | { status: 'no_challenge' | 'no_code' | 'not_configured' }
 *   | { status: 'completed'; key: string; length: number }
 *   | { status: 'error'; code: string; error: string; challengeCleared: boolean }
 * >}
 */
export async function tryCompletePendingChallengeWithPushbullet(env, opts = {}) {
  const token = typeof env?.PUSHBULLET_API_KEY === 'string' ? env.PUSHBULLET_API_KEY.trim() : '';
  if (!token) {
    return { status: 'not_configured' };
  }
  const clock = opts.clock ?? Date.now;
  const now = clock();
  const challenge = await readPendingChallenge(env);
  if (
    !challenge ||
    challenge.tokenExpiresAt <= now + CHALLENGE_REUSE_BUFFER_MS ||
    challenge.smsExpiresAt <= now + CHALLENGE_REUSE_BUFFER_MS
  ) {
    return { status: 'no_challenge' };
  }
  if (challenge.sentAt <= 0) {
    return { status: 'no_code' };
  }

  /** @type {import('./pushbullet-sms.js').PushbulletSmsInbox} */
  let inbox;
  /** @type {string | null} */
  let code;
  try {
    inbox = await openPushbulletSmsInbox(env, {
      fetchImpl: opts.pushbulletFetchImpl,
      requestTimeoutMs: opts.requestTimeoutMs,
      ...(challenge.pushbulletBaselineIds
        ? { initialSeen: challenge.pushbulletBaselineIds }
        : { skipBaseline: true }),
    });
    code = await inbox.readCode(challenge.sentAt - CLOCK_SKEW_S * 1000);
  } catch (error) {
    const codeName = error instanceof PushbulletSmsError ? error.code : 'PUSHBULLET_UNAVAILABLE';
    return {
      status: 'error',
      code: codeName,
      error: error instanceof Error ? error.message : 'Pushbullet SMS lookup failed',
      challengeCleared: false,
    };
  }

  if (!code) {
    return { status: 'no_code' };
  }

  const verified = await completeRememberMfa(env, code, {
    fetchImpl: opts.fetchImpl,
    clock,
  });
  if (verified.ok) {
    return { status: 'completed', key: verified.key, length: verified.length };
  }
  const stillPending = await hasPendingRememberMfaChallenge(env);
  if (stillPending && verified.rejected) {
    await updatePendingChallengeBaseline(env, inbox.snapshotSeen(), now);
  }
  return {
    status: 'error',
    code: verified.code,
    error: verified.error,
    challengeCleared: !stillPending,
  };
}
