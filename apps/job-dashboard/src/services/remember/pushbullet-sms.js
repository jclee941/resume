/**
 * @fileoverview Pushbullet SMS inbox reader for Remember MFA verification codes. Uses direct
 * `fetch` against Pushbullet REST endpoints (`PUSHBULLET_API_KEY` stays local to the Worker and
 * never goes through `rememberFetch`/Browser Rendering), ignores non-Remember SMS and baseline
 * threads, fails fast on E2E encryption, and never logs or retains OTP codes or SMS bodies.
 * @module services/remember/pushbullet-sms
 */

export const PUSHBULLET_API_URL = 'https://api.pushbullet.com';
export const DEFAULT_POLL_TIMEOUT_MS = 60_000;
export const DEFAULT_POLL_INTERVAL_MS = 3_000;
export const CLOCK_SKEW_S = 15;
export const PER_REQUEST_TIMEOUT_MS = 10_000;
export const MAX_TRANSIENT_POLL_ERRORS = 3;
export const MAX_BASELINE_IDS_PER_DEVICE = 100;

const REMEMBER_BRAND_PATTERN =
  /(?:리멤버|\[remember\]|\bremember\b(?=\s+(?:인증|verification|code|app|career)))/i;
const OTP_CODE_PATTERN = /(?:인증\s*번호|verification\s*code)[^\d]{0,12}(\d{4,8})(?!\d)/i;

/**
 * @typedef {'PUSHBULLET_NOT_CONFIGURED'
 *   | 'PUSHBULLET_NO_SMS_DEVICE'
 *   | 'PUSHBULLET_ENCRYPTED'
 *   | 'PUSHBULLET_UNAVAILABLE'} PushbulletSmsErrorCode
 *
 * @typedef {{
 *   PUSHBULLET_API_KEY?: string;
 * }} PushbulletEnv
 *
 * @typedef {{
 *   fetchImpl?: typeof fetch;
 *   apiBaseUrl?: string;
 *   requestTimeoutMs?: number;
 *   initialSeen?: Record<string, string[]>;
 *   skipBaseline?: boolean;
 * }} OpenPushbulletInboxOptions
 *
 * @typedef {{
 *   deviceIds: string[];
 *   snapshotSeen: () => Record<string, string[]>;
 *   readCode: (notBeforeMs: number) => Promise<string | null>;
 * }} PushbulletSmsInbox
 *
 * @typedef {'PUSHBULLET_TIMEOUT'
 *   | 'PUSHBULLET_ENCRYPTED'
 *   | 'PUSHBULLET_UNAVAILABLE'} PushbulletWaitFailureReason
 *
 * @typedef {{ ok: true; code: string } | { ok: false; reason: PushbulletWaitFailureReason }} PushbulletWaitResult
 */

export class PushbulletSmsError extends Error {
  /**
   * @param {PushbulletSmsErrorCode} code
   * @param {string} [detail]
   */
  constructor(code, detail) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'PushbulletSmsError';
    /** @type {PushbulletSmsErrorCode} */
    this.code = code;
  }
}

/**
 * Extract a 4-8 digit Remember OTP code from an SMS body without echoing message text.
 * Ignores SMS messages that do not mention Remember.
 * @param {unknown} body
 * @returns {string | null}
 */
export function extractRememberMfaCode(body) {
  if (typeof body !== 'string') return null;
  if (!REMEMBER_BRAND_PATTERN.test(body)) return null;
  const match = body.match(OTP_CODE_PATTERN);
  return match?.[1] ?? null;
}

/**
 * @param {string} url
 * @param {string} token
 * @param {typeof fetch} fetchImpl
 * @param {number} timeoutMs
 * @returns {Promise<Record<string, unknown>>}
 */
async function fetchPushbulletJson(url, token, fetchImpl, timeoutMs) {
  /** @type {Response} */
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        'Access-Token': token,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new PushbulletSmsError('PUSHBULLET_UNAVAILABLE', 'Pushbullet request failed');
  }

  if (!response.ok) {
    throw new PushbulletSmsError('PUSHBULLET_UNAVAILABLE', `HTTP ${response.status}`);
  }

  try {
    const parsed = /** @type {unknown} */ (await response.json());
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('non-object');
    }
    return /** @type {Record<string, unknown>} */ (parsed);
  } catch {
    throw new PushbulletSmsError('PUSHBULLET_UNAVAILABLE', 'Invalid Pushbullet JSON response');
  }
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeMessageId(raw) {
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  return '';
}

/**
 * @param {unknown[]} threads
 * @param {Map<string, number>} seen
 * @param {number} minTimestampS
 * @returns {{ code: string; timestamp: number } | null}
 */
function scanDeviceThreads(threads, seen, minTimestampS) {
  /** @type {{ code: string; timestamp: number } | null} */
  let newest = null;
  for (const item of threads) {
    if (!item || typeof item !== 'object') continue;
    const latest = /** @type {Record<string, unknown>} */ (item).latest;
    if (!latest || typeof latest !== 'object') continue;
    const msg = /** @type {Record<string, unknown>} */ (latest);
    const id = normalizeMessageId(msg.id);
    if (!id || seen.has(id)) continue;
    const msgTs =
      typeof msg.timestamp === 'number' && Number.isFinite(msg.timestamp) ? msg.timestamp : 0;
    seen.set(id, msgTs > 0 ? msgTs : 1);

    if (msg.direction !== 'incoming') continue;
    if (typeof msg.timestamp !== 'number' || !Number.isFinite(msg.timestamp)) continue;
    if (msg.timestamp < minTimestampS) continue;

    const code = extractRememberMfaCode(msg.body);
    if (code && (!newest || msg.timestamp > newest.timestamp)) {
      newest = { code, timestamp: msg.timestamp };
    }
  }
  return newest;
}

/**
 * Snapshot existing threads keeping the newest MAX_BASELINE_IDS_PER_DEVICE IDs by timestamp.
 * @param {unknown[]} threads
 * @returns {Map<string, number>}
 */
function buildBaselineSeenMap(threads) {
  /** @type {Array<{ id: string; timestamp: number }>} */
  const collected = [];
  for (const thread of threads) {
    if (!thread || typeof thread !== 'object') continue;
    const latest = /** @type {Record<string, unknown>} */ (thread).latest;
    if (!latest || typeof latest !== 'object') continue;
    const msg = /** @type {Record<string, unknown>} */ (latest);
    const id = normalizeMessageId(msg.id);
    if (!id) continue;
    const ts =
      typeof msg.timestamp === 'number' && Number.isFinite(msg.timestamp) ? msg.timestamp : 0;
    collected.push({ id, timestamp: ts > 0 ? ts : 1 });
  }
  collected.sort((a, b) => b.timestamp - a.timestamp);
  /** @type {Map<string, number>} */
  const seen = new Map();
  for (const item of collected.slice(0, MAX_BASELINE_IDS_PER_DEVICE)) {
    seen.set(item.id, item.timestamp);
  }
  return seen;
}

/**
 * @param {Record<string, unknown>} payload
 * @returns {unknown[]}
 */
function extractThreadsArray(payload) {
  if (payload.encrypted === true) {
    throw new PushbulletSmsError(
      'PUSHBULLET_ENCRYPTED',
      'Pushbullet SMS sync is E2E encrypted; disable E2E encryption in the Pushbullet app'
    );
  }
  if (!Array.isArray(payload.threads)) {
    throw new PushbulletSmsError('PUSHBULLET_UNAVAILABLE', 'Malformed Pushbullet threads payload');
  }
  return payload.threads;
}

/**
 * Connect directly to Pushbullet, locate active SMS-capable devices, and record baseline
 * message IDs (or restore them from `initialSeen`) before polling for new Remember OTPs.
 * @param {PushbulletEnv} env
 * @param {OpenPushbulletInboxOptions} [opts]
 * @returns {Promise<PushbulletSmsInbox>}
 */
export async function openPushbulletSmsInbox(env, opts = {}) {
  const token = typeof env?.PUSHBULLET_API_KEY === 'string' ? env.PUSHBULLET_API_KEY.trim() : '';
  if (!token) {
    throw new PushbulletSmsError('PUSHBULLET_NOT_CONFIGURED', 'PUSHBULLET_API_KEY is required');
  }

  const fetchImpl = opts.fetchImpl ?? fetch;
  const apiBaseUrl = (opts.apiBaseUrl ?? PUSHBULLET_API_URL).replace(/\/+$/, '');
  const timeoutMs =
    typeof opts.requestTimeoutMs === 'number' && opts.requestTimeoutMs > 0
      ? opts.requestTimeoutMs
      : PER_REQUEST_TIMEOUT_MS;

  const devicesPayload = await fetchPushbulletJson(
    `${apiBaseUrl}/v2/devices`,
    token,
    fetchImpl,
    timeoutMs
  );
  if (!Array.isArray(devicesPayload.devices)) {
    throw new PushbulletSmsError('PUSHBULLET_UNAVAILABLE', 'Malformed Pushbullet devices payload');
  }

  /** @type {string[]} */
  const deviceIds = [];
  for (const item of devicesPayload.devices) {
    if (!item || typeof item !== 'object') continue;
    const d = /** @type {Record<string, unknown>} */ (item);
    if (d.active === true && d.has_sms === true && typeof d.iden === 'string' && d.iden) {
      deviceIds.push(d.iden);
    }
  }
  if (deviceIds.length === 0) {
    throw new PushbulletSmsError(
      'PUSHBULLET_NO_SMS_DEVICE',
      'No active SMS-capable Pushbullet device available'
    );
  }

  /** @type {Map<string, Map<string, number>>} */
  const seenByDevice = new Map();
  const initialSeen = opts.initialSeen;

  await Promise.all(
    deviceIds.map(async (deviceId) => {
      const provided =
        initialSeen && Object.hasOwn(initialSeen, deviceId) ? initialSeen[deviceId] : undefined;
      if (Array.isArray(provided)) {
        const cleanIds = provided
          .filter((entry) => typeof entry === 'string' && entry.length > 0)
          .slice(0, MAX_BASELINE_IDS_PER_DEVICE);
        seenByDevice.set(deviceId, new Map(cleanIds.map((id) => [id, 0])));
        return;
      }
      if (opts.skipBaseline) {
        seenByDevice.set(deviceId, new Map());
        return;
      }

      const payload = await fetchPushbulletJson(
        `${apiBaseUrl}/v2/permanents/${encodeURIComponent(deviceId)}_threads`,
        token,
        fetchImpl,
        timeoutMs
      );
      const threads = extractThreadsArray(payload);
      seenByDevice.set(deviceId, buildBaselineSeenMap(threads));
    })
  );

  return {
    deviceIds,
    snapshotSeen() {
      /** @type {Record<string, string[]>} */
      const out = {};
      for (const [deviceId, seen] of seenByDevice.entries()) {
        const entries = Array.from(seen.entries());
        const fresh = entries
          .filter(([, ts]) => ts > 0)
          .sort((a, b) => b[1] - a[1])
          .map(([id]) => id);
        const restored = entries.filter(([, ts]) => ts <= 0).map(([id]) => id);
        out[deviceId] = [...fresh, ...restored].slice(0, MAX_BASELINE_IDS_PER_DEVICE);
      }
      return out;
    },
    async readCode(notBeforeMs) {
      const minTimestampS = Math.floor(notBeforeMs / 1000);
      const perDevice = await Promise.all(
        deviceIds.map(async (deviceId) => {
          const payload = await fetchPushbulletJson(
            `${apiBaseUrl}/v2/permanents/${encodeURIComponent(deviceId)}_threads`,
            token,
            fetchImpl,
            timeoutMs
          );
          const threads = extractThreadsArray(payload);
          const seen = seenByDevice.get(deviceId) ?? new Map();
          seenByDevice.set(deviceId, seen);
          return scanDeviceThreads(threads, seen, minTimestampS);
        })
      );

      /** @type {{ code: string; timestamp: number } | null} */
      let newest = null;
      for (const candidate of perDevice) {
        if (candidate && (!newest || candidate.timestamp > newest.timestamp)) {
          newest = candidate;
        }
      }
      return newest?.code ?? null;
    },
  };
}

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Poll a Pushbullet SMS inbox until a Remember OTP code arrives or a terminal bound is hit.
 * Never throws.
 * @param {PushbulletSmsInbox} inbox
 * @param {{
 *   sentAt: number;
 *   timeoutMs?: number;
 *   intervalMs?: number;
 *   clock?: () => number;
 *   sleep?: (ms: number) => Promise<void>;
 * }} opts
 * @returns {Promise<PushbulletWaitResult>}
 */
export async function waitForPushbulletRememberCode(inbox, opts) {
  const {
    sentAt,
    timeoutMs = DEFAULT_POLL_TIMEOUT_MS,
    intervalMs = DEFAULT_POLL_INTERVAL_MS,
    clock = Date.now,
    sleep = defaultSleep,
  } = opts;
  const notBeforeMs = sentAt - CLOCK_SKEW_S * 1000;
  const deadline = clock() + timeoutMs;
  let consecutiveErrors = 0;

  for (;;) {
    try {
      const code = await inbox.readCode(notBeforeMs);
      if (code) {
        return { ok: true, code };
      }
      consecutiveErrors = 0;
    } catch (error) {
      if (error instanceof PushbulletSmsError && error.code === 'PUSHBULLET_ENCRYPTED') {
        return { ok: false, reason: 'PUSHBULLET_ENCRYPTED' };
      }
      consecutiveErrors += 1;
      if (consecutiveErrors >= MAX_TRANSIENT_POLL_ERRORS) {
        return { ok: false, reason: 'PUSHBULLET_UNAVAILABLE' };
      }
    }

    if (clock() + intervalMs > deadline) {
      return { ok: false, reason: 'PUSHBULLET_TIMEOUT' };
    }
    await sleep(intervalMs);
  }
}
