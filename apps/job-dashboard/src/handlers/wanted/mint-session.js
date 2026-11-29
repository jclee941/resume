/**
 * @fileoverview Mints a Wanted OneID session cookie and stores it in KV as
 * `auth:wanted` — the credential the worker's Wanted sync/crawl paths read
 * directly as a Cookie header (see services/resume-platform-sync/wanted.js).
 * The Cloudflare Worker self-mints on a schedule.
 * @module handlers/wanted/mint-session
 */

import { readPlatformSession, writePlatformSession } from '../../services/platform-session.js';

export const WANTED_TOKEN_URL = 'https://id-api.wanted.co.kr/v1/auth/token';
export const WANTED_PROFILE_URL = 'https://www.wanted.co.kr/api/v4/user';
export const AUTH_WANTED_KEY = 'auth:wanted';
export const WANTED_SESSION_TTL_S = 60 * 60 * 12; // 12h

/**
 * @typedef {{
 *   WANTED_EMAIL?: string;
 *   WANTED_PASSWORD?: string;
 *   WANTED_ONEID_CLIENT_ID?: string;
 *   ENCRYPTION_KEY?: string;
 *   SESSIONS?: { get?: Function; put?: Function };
 *   [key: string]: unknown;
 * }} WantedEnv
 */

/**
 * Whether `env` has the OneID login credentials and KV writer needed to mint and store a
 * fresh Wanted session on demand.
 * @param {WantedEnv | null | undefined} env
 * @returns {env is WantedEnv & { SESSIONS: { get: Function; put: Function } }}
 */
export function hasWantedCredentials(env) {
  return Boolean(
    env?.WANTED_EMAIL &&
    env?.WANTED_PASSWORD &&
    env?.WANTED_ONEID_CLIENT_ID &&
    typeof env?.SESSIONS?.put === 'function'
  );
}

/**
 * @param {string} clientId
 * @returns {string}
 */
function buildWantedOneIdLoginUrl(clientId) {
  const url = new URL('https://id.wanted.co.kr/login');
  url.searchParams.set('service', 'wanted');
  url.searchParams.set('before_url', 'https://www.wanted.co.kr/');
  url.searchParams.set('client_id', clientId);
  return url.toString();
}

/**
 * Mint a fresh Wanted OneID session cookie via the password grant.
 * @param {WantedEnv} env
 * @param {{fetchImpl?: typeof fetch}} [opts]
 * @returns {Promise<string>} cookie string `WWW_ONEID_ACCESS_TOKEN=<token>`
 */
export async function mintWantedSession(env, { fetchImpl = fetch } = {}) {
  const email = env?.WANTED_EMAIL;
  const password = env?.WANTED_PASSWORD;
  const clientId = env?.WANTED_ONEID_CLIENT_ID;

  if (!email) throw new Error('WANTED_EMAIL is required to mint a Wanted session');
  if (!password) throw new Error('WANTED_PASSWORD is required to mint a Wanted session');
  if (!clientId) throw new Error('WANTED_ONEID_CLIENT_ID is required to mint a Wanted session');

  const response = await fetchImpl(WANTED_TOKEN_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Origin: 'https://id.wanted.co.kr',
      Referer: buildWantedOneIdLoginUrl(clientId),
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      'oneid-agent': 'web',
    },
    body: JSON.stringify({
      grant_type: 'password',
      email,
      password,
      client_id: clientId,
      beforeUrl: 'https://www.wanted.co.kr/',
      redirect_url: null,
      stay_signed_in: true,
    }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`OneID token request failed (${response.status}): ${body.slice(0, 300)}`);
  }

  const payload = await response.json();
  const token = payload?.token;
  if (typeof token !== 'string' || token.length === 0) {
    throw new Error('OneID token response did not include a usable token');
  }

  return `WWW_ONEID_ACCESS_TOKEN=${token}`;
}

/**
 * Mint a Wanted session and store it encrypted in KV as `auth:wanted`. Never throws —
 * callers (admin route, scheduled cron) get a plain result back either way.
 * @param {WantedEnv & { SESSIONS: { put: Function } }} env
 * @param {{fetchImpl?: typeof fetch}} [opts]
 * @returns {Promise<{ok:true,key:string,length:number}|{ok:false,error:string}>}
 */
export async function refreshWantedSession(env, opts = {}) {
  try {
    const cookie = await mintWantedSession(env, opts);
    await validateWantedSession(cookie, opts);
    await writePlatformSession(env, 'wanted', cookie, WANTED_SESSION_TTL_S);
    return { ok: true, key: AUTH_WANTED_KEY, length: cookie.length };
  } catch (err) {
    return {
      ok: false,
      error: /** @type {{ message?: string }} */ (err)?.message || String(err),
    };
  }
}

/**
 * Run `fn` with the stored KV Wanted session, minting a fresh session via `refreshWantedSession`
 * when KV has none (and credentials are present) or when `isRejected` flags an expired session.
 * If KV has no session and credentials are absent, calls `onMissing()` when provided.
 * @template T
 * @param {WantedEnv & Parameters<typeof readPlatformSession>[0]} env
 * @param {(cookie: string) => Promise<T>} fn
 * @param {{
 *   isRejected?: (error: unknown) => boolean;
 *   refresh?: typeof refreshWantedSession;
 *   onMissing?: () => T | Promise<T>;
 * }} [opts]
 * @returns {Promise<T>}
 */
export async function withWantedSession(env, fn, opts = {}) {
  const { isRejected = () => false, refresh = refreshWantedSession, onMissing } = opts;
  const mintFresh = async () => {
    const refreshed = await refresh(
      /** @type {WantedEnv & { SESSIONS: { put: Function } }} */ (env)
    );
    if (!refreshed.ok) {
      throw new Error(`Wanted session refresh failed: ${refreshed.error}`);
    }
    const minted = await readPlatformSession(env, 'wanted');
    if (!minted) {
      throw new Error('No Wanted session after refresh');
    }
    return minted;
  };

  const stored = await readPlatformSession(env, 'wanted');
  if (stored) {
    try {
      return await fn(stored);
    } catch (error) {
      if (!isRejected(error) || !hasWantedCredentials(env)) {
        throw error;
      }
      return fn(await mintFresh());
    }
  }

  if (!hasWantedCredentials(env) && onMissing) {
    return onMissing();
  }
  return fn(await mintFresh());
}

/**
 * @param {string} cookie
 * @param {{ fetchImpl?: typeof fetch }} [opts]
 * @returns {Promise<void>}
 */
async function validateWantedSession(cookie, { fetchImpl = fetch } = {}) {
  const response = await fetchImpl(WANTED_PROFILE_URL, {
    headers: {
      Accept: 'application/json',
      Cookie: cookie,
      Origin: 'https://www.wanted.co.kr',
      Referer: 'https://www.wanted.co.kr/',
    },
  });
  const payload = await response.json().catch(() => null);
  const user = payload?.data || payload?.user || payload;
  const valid = response.ok && Boolean(user?.id || user?.oneid || user?.email || user?.name);
  if (!valid) {
    throw new Error(`Wanted profile validation failed with status ${response.status}`);
  }
}
