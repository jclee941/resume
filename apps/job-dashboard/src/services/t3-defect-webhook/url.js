/**
 * Shared URL validation primitives for outbound T3 Code webhooks.
 * Mirrors youtube/src/core/t3_webhook_url.py with strict SSRF / IPv4 / IPv6 guards.
 */

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const MAX_WEBHOOK_URL_LENGTH = 2_048;

/**
 * @typedef {'blank'
 *   | 'bad_char'
 *   | 'too_long'
 *   | 'trailing_hash'
 *   | 'bad_split'
 *   | 'userinfo'
 *   | 'fragment'
 *   | 'missing_host'
 *   | 'scheme'
 *   | 'private_host'
 *   | 'port'} WebhookUrlIssue
 *
 * @typedef {{ allowLoopback?: boolean }} WebhookUrlOptions
 */

/**
 * Parse a canonical IPv6 literal (as normalized by WHATWG URL) into 8 16-bit unsigned groups.
 * Returns null if the string is not a valid IPv6 literal.
 * @param {string} host
 * @returns {number[] | null}
 */
function parseIpv6Groups(host) {
  const doubleColonParts = host.split('::');
  if (doubleColonParts.length > 2) return null;

  /** @type {(segment: string) => number[] | null} */
  const parsePart = (segment) => {
    if (!segment) return [];
    const tokens = segment.split(':');
    /** @type {number[]} */
    const out = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (token.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const v4 = token.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
        if (!v4) return null;
        const octets = v4.slice(1).map(Number);
        if (octets.some((n) => n < 0 || n > 255)) return null;
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(token)) return null;
        out.push(Number.parseInt(token, 16));
      }
    }
    return out;
  };

  const head = parsePart(doubleColonParts[0]);
  if (!head) return null;
  if (doubleColonParts.length === 1) {
    return head.length === 8 ? head : null;
  }
  const tail = parsePart(doubleColonParts[1]);
  if (!tail) return null;
  const missing = 8 - (head.length + tail.length);
  if (missing < 1) return null;
  return [...head, ...new Array(missing).fill(0), ...tail];
}

/**
 * Checks whether an IPv4 address (4 octets) belongs to a non-global, private, loopback, or
 * reserved block.
 * @param {number} a
 * @param {number} b
 * @param {number} c
 * @param {number} d
 * @param {boolean} allowLoopback
 * @returns {boolean}
 */
function isBlockedIpv4(a, b, c, d, allowLoopback) {
  if (allowLoopback && a === 127 && b === 0 && c === 0 && d === 1) return false;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // Link-local / cloud metadata 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918 172.16.0.0/12
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF protocol / TEST-NET-1
  if (a === 192 && b === 168) return true; // RFC1918 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmark 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // Multicast (224/4), Reserved (240/4), Broadcast
  return false;
}

/**
 * Checks whether an IPv6 literal belongs to any non-global / embedded-IPv4 / special-use block.
 * @param {string} host
 * @param {boolean} allowLoopback
 * @returns {boolean}
 */
function isBlockedIpv6(host, allowLoopback) {
  const groups = parseIpv6Groups(host);
  if (!groups) return true; // Fail closed on unparseable IPv6
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;

  // ::1/128 loopback
  if (
    g0 === 0 &&
    g1 === 0 &&
    g2 === 0 &&
    g3 === 0 &&
    g4 === 0 &&
    g5 === 0 &&
    g6 === 0 &&
    g7 === 1
  ) {
    return !allowLoopback;
  }
  // ::/96 (unspecified :: and deprecated IPv4-compatible IPv6 ::a.b.c.d)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return true;
  // ::ffff:0:0/96 (IPv4-mapped IPv6) and ::ffff:0:0:0/96 (RFC 2765 IPv4-translated IPv6)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) return true;
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) return true;
  // 64:ff9b::/96 and 64:ff9b:1::/48 (NAT64)
  if (g0 === 0x0064 && g1 === 0xff9b && (g2 === 0 || g2 === 1)) return true;
  // 100::/64 (discard-only)
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;
  // 2001::/32 (Teredo) and 2001:db8::/32 (documentation)
  if (g0 === 0x2001 && (g1 === 0 || g1 === 0x0db8)) return true;
  // 2002::/16 (6to4)
  if (g0 === 0x2002) return true;
  // fc00::/7 (Unique Local Address)
  if ((g0 & 0xfe00) === 0xfc00) return true;
  // fe80::/10 (Link-Local) and fec0::/10 (deprecated Site-Local)
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true;
  // ff00::/8 (Multicast)
  if ((g0 & 0xff00) === 0xff00) return true;

  return false;
}

/**
 * Checks whether a normalized hostname targets a private, loopback, single-label, or internal host.
 * Loopback is permitted only when `allowLoopback` is explicitly true.
 * @param {string} rawHostname
 * @param {boolean} allowLoopback
 * @returns {boolean}
 */
function isPrivateOrInternalHost(rawHostname, allowLoopback) {
  const host = rawHostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!host) return true;

  if (host === 'localhost') {
    return !allowLoopback;
  }
  if (host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }

  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b, c, d] = ipv4.slice(1).map(Number);
    if (a > 255 || b > 255 || c > 255 || d > 255) return true;
    return isBlockedIpv4(a, b, c, d, allowLoopback);
  }

  if (host.includes(':')) {
    return isBlockedIpv6(host, allowLoopback);
  }

  // Reject single-label hostnames (e.g., `metadata`, `db`, `redis`) that resolve internally.
  if (!host.includes('.')) {
    return true;
  }

  return false;
}

/**
 * Normalize and classify any structural issue on an outbound T3 webhook URL.
 * Loopback hosts and `http://` loopback URLs require explicit `{ allowLoopback: true }`.
 * @param {unknown} raw
 * @param {WebhookUrlOptions} [options]
 * @returns {{ url: string; issue: WebhookUrlIssue | null }}
 */
export function inspectWebhookUrl(raw, options = {}) {
  const allowLoopback = options.allowLoopback === true;
  if (typeof raw !== 'string') {
    return { url: '', issue: 'blank' };
  }
  const cleaned = raw.trim();
  if (!cleaned) {
    return { url: cleaned, issue: 'blank' };
  }
  for (let i = 0; i < cleaned.length; i += 1) {
    const code = cleaned.charCodeAt(i);
    if (code <= 32 || code === 127) {
      return { url: cleaned, issue: 'bad_char' };
    }
  }
  if (cleaned.length > MAX_WEBHOOK_URL_LENGTH) {
    return { url: cleaned, issue: 'too_long' };
  }
  if (cleaned.endsWith('#')) {
    return { url: cleaned, issue: 'trailing_hash' };
  }

  /** @type {URL} */
  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    return { url: cleaned, issue: 'bad_split' };
  }

  if (parsed.username || parsed.password) {
    return { url: cleaned, issue: 'userinfo' };
  }
  if (parsed.hash) {
    return { url: cleaned, issue: 'fragment' };
  }

  const host = parsed.hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!host) {
    return { url: cleaned, issue: 'missing_host' };
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'https:' && protocol !== 'http:') {
    return { url: cleaned, issue: 'scheme' };
  }
  if (protocol === 'http:' && !(allowLoopback && LOOPBACK_HOSTS.has(host))) {
    return { url: cleaned, issue: 'scheme' };
  }
  if (isPrivateOrInternalHost(host, allowLoopback)) {
    return { url: cleaned, issue: 'private_host' };
  }

  if (parsed.port) {
    const port = Number(parsed.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return { url: cleaned, issue: 'port' };
    }
  }

  return { url: parsed.toString(), issue: null };
}

/**
 * Validate an HTTPS T3 webhook destination without embedded credentials.
 * Pass `{ allowLoopback: true }` only in local test harnesses.
 * @param {unknown} raw
 * @param {WebhookUrlOptions} [options]
 * @returns {string}
 */
export function validateT3DefectWebhookUrl(raw, options = {}) {
  const { url, issue } = inspectWebhookUrl(raw, options);
  switch (issue) {
    case null:
      return url;
    case 'blank':
      throw new Error('webhook URL must not be blank');
    case 'bad_char':
      throw new Error('webhook URL must not contain whitespace or control characters');
    case 'too_long':
      throw new Error('webhook URL exceeds maximum length');
    case 'trailing_hash':
    case 'fragment':
      throw new Error('webhook URL must not include a URL fragment');
    case 'userinfo':
      throw new Error('webhook URL must not embed userinfo credentials');
    case 'bad_split':
    case 'missing_host':
      throw new Error('webhook URL must include a valid hostname');
    case 'scheme':
      throw new Error('webhook URL must use https');
    case 'private_host':
      throw new Error('webhook URL must not target private, loopback, or internal addresses');
    case 'port':
      throw new Error('webhook URL port must be between 1 and 65535');
  }
}
