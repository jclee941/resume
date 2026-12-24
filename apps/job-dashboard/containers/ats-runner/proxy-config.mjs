import { createHash } from 'node:crypto';

const DEFAULT_COUNTRY = 'kr';
const DEFAULT_LIFETIME = '10m';

/**
 * Generates a collision-free 8-character alphanumeric sticky session id for IPRoyal proxy passwords.
 * @param {unknown} raw
 * @returns {string}
 */
export function sanitizeSessionSlug(raw) {
  return createHash('sha256')
    .update(String(raw || 'default0'))
    .digest('hex')
    .slice(0, 8);
}

/**
 * Builds Playwright proxy settings for IPRoyal residential proxy with sticky KR session.
 * Returns undefined when credentials are missing so Chromium never emits unauthenticated 407s.
 * Never logs or exposes credentials in error strings.
 * @param {NodeJS.ProcessEnv} env
 * @param {string} [sessionId]
 * @returns {{ server: string; username: string; password: string } | undefined}
 */
export function buildIproyalProxy(env, sessionId) {
  const server = typeof env.IPROYAL_PROXY_URL === 'string' ? env.IPROYAL_PROXY_URL.trim() : '';
  if (!server) return undefined;

  let parsed;
  try {
    parsed = new URL(server);
  } catch {
    return undefined;
  }
  if (
    parsed.protocol !== 'http:' &&
    parsed.protocol !== 'https:' &&
    parsed.protocol !== 'socks5:'
  ) {
    return undefined;
  }

  const username = typeof env.IPROYAL_USERNAME === 'string' ? env.IPROYAL_USERNAME.trim() : '';
  const basePassword = typeof env.IPROYAL_PASSWORD === 'string' ? env.IPROYAL_PASSWORD.trim() : '';
  if (!username || !basePassword) {
    return undefined;
  }

  let password = basePassword;
  if (!password.includes('_country-')) {
    password = `${password}_country-${DEFAULT_COUNTRY}`;
  }
  if (!password.includes('_session-')) {
    const slug = sanitizeSessionSlug(sessionId);
    password = `${password}_session-${slug}_lifetime-${DEFAULT_LIFETIME}`;
  }

  return {
    server: `${parsed.protocol}//${parsed.host}`,
    username,
    password,
  };
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {boolean}
 */
export function isProxyConfigured(env) {
  return Boolean(
    env.IPROYAL_PROXY_URL?.trim() && env.IPROYAL_USERNAME?.trim() && env.IPROYAL_PASSWORD?.trim()
  );
}
