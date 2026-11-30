/**
 * Pure logic of the response header check: two sets of response headers in, one result per check
 * out. No DOM, no globals, no network.
 * @module lab-headers-engine
 */

/**
 * @typedef {'ok' | 'missing' | 'weak'} HeaderVerdict
 * @typedef {Record<string, string>} HeaderMap Header values keyed by lower-case name.
 * @typedef {{ id: string, verdict: HeaderVerdict, observed: string }} CheckResult
 */

const ABSENT = '-';
const ONE_YEAR_SECONDS = 31536000;

/**
 * @param {Iterable<readonly [string, string]>} entries
 * @returns {HeaderMap}
 */
export function normalizeHeaders(entries) {
  /** @type {HeaderMap} */
  const map = {};
  for (const [name, value] of entries) map[name.toLowerCase()] = String(value).trim();
  return map;
}

/**
 * Splits a policy on `;`; the first occurrence of a directive wins, as in the CSP spec.
 * @param {string | undefined} value
 * @returns {Map<string, string[]>} directive name (lower case) to its tokens
 */
export function parseCsp(value) {
  /** @type {Map<string, string[]>} */
  const directives = new Map();
  for (const part of (value ?? '').split(';')) {
    const [name, ...tokens] = part.trim().split(/\s+/);
    if (name && !directives.has(name.toLowerCase())) directives.set(name.toLowerCase(), tokens);
  }
  return directives;
}

/**
 * @param {string[] | undefined} tokens
 * @param {string} keyword
 * @returns {boolean}
 */
function hasKeyword(tokens, keyword) {
  return (tokens ?? []).some((token) => token.toLowerCase() === keyword);
}

/**
 * @param {HeaderMap} headers
 * @returns {string | null} the nonce of script-src, if it carries one
 */
function scriptNonce(headers) {
  const tokens = parseCsp(headers['content-security-policy']).get('script-src') ?? [];
  const match = tokens.map((token) => /^'nonce-([^']+)'$/i.exec(token)).find(Boolean);
  return match ? match[1] : null;
}

/**
 * @param {string} id
 * @param {HeaderVerdict} verdict
 * @param {string} observed
 * @returns {CheckResult}
 */
function result(id, verdict, observed) {
  return { id, verdict, observed };
}

/**
 * Verdict for a check that needs a header (or its CSP) to be present and to meet a condition.
 * @param {string} id
 * @param {string | undefined} header
 * @param {boolean} met
 * @param {string} observed
 * @returns {CheckResult}
 */
function graded(id, header, met, observed) {
  if (header === undefined) return result(id, 'missing', ABSENT);
  return result(id, met ? 'ok' : 'weak', observed || ABSENT);
}

/** @param {HeaderMap} a */
function cspDefault(a) {
  const csp = a['content-security-policy'];
  const tokens = parseCsp(csp).get('default-src');
  const observed = tokens ? `default-src ${tokens.join(' ')}`.trim() : '';
  return graded('csp-default', csp, tokens?.length === 1 && hasKeyword(tokens, "'none'"), observed);
}

/**
 * @param {HeaderMap} a
 * @param {HeaderMap} b
 */
function cspNonce(a, b) {
  const csp = a['content-security-policy'];
  const nonces = [scriptNonce(a), scriptNonce(b)];
  const observed = nonces.filter(Boolean).join(' / ');
  const [first, second] = nonces;
  return graded('csp-nonce', csp, Boolean(first && second && first !== second), observed);
}

/** @param {HeaderMap} a */
function cspStrictDynamic(a) {
  const csp = a['content-security-policy'];
  const tokens = parseCsp(csp).get('script-src');
  return graded(
    'csp-strict-dynamic',
    csp,
    hasKeyword(tokens, "'strict-dynamic'"),
    tokens ? `script-src ${tokens.filter((t) => !/^'nonce-/i.test(t)).join(' ')}` : ''
  );
}

/** @param {HeaderMap} a */
function frameAncestors(a) {
  const csp = a['content-security-policy'];
  const xfo = a['x-frame-options'];
  const tokens = parseCsp(csp).get('frame-ancestors');
  const parts = [
    tokens ? `frame-ancestors ${tokens.join(' ')}` : '',
    xfo ? `X-Frame-Options: ${xfo}` : '',
  ];
  const met = tokens?.length === 1 && hasKeyword(tokens, "'none'");
  return graded('frame-ancestors', csp ?? xfo, Boolean(met), parts.filter(Boolean).join('; '));
}

/** @param {HeaderMap} a */
function hsts(a) {
  const value = a['strict-transport-security'];
  const maxAge = Number(/max-age=(\d+)/i.exec(value ?? '')?.[1] ?? 0);
  const subdomains = /(?:^|;)\s*includeSubDomains\s*(?:;|$)/i.test(value ?? '');
  return graded('hsts', value, maxAge >= ONE_YEAR_SECONDS && subdomains, value ?? '');
}

/** @param {HeaderMap} a */
function nosniff(a) {
  const value = a['x-content-type-options'];
  return graded('nosniff', value, value?.toLowerCase() === 'nosniff', value ?? '');
}

const REFERRER_POLICIES = [
  'no-referrer',
  'no-referrer-when-downgrade',
  'same-origin',
  'origin',
  'strict-origin',
  'origin-when-cross-origin',
  'strict-origin-when-cross-origin',
  'unsafe-url',
];

/** Policies that keep the path and query of this page from other origins. */
const PRIVATE_REFERRERS = new Set([
  'no-referrer',
  'same-origin',
  'strict-origin',
  'strict-origin-when-cross-origin',
]);

/**
 * A browser applies the last policy of the list that it knows, so a list falls back from right to
 * left.
 * @param {HeaderMap} a
 */
function referrer(a) {
  const value = a['referrer-policy'];
  const policy = (value ?? '')
    .split(',')
    .map((token) => token.trim().toLowerCase())
    .filter((token) => REFERRER_POLICIES.includes(token))
    .at(-1);
  return graded('referrer', value, PRIVATE_REFERRERS.has(policy ?? ''), value ?? '');
}

/** @param {HeaderMap} a */
function crossOrigin(a) {
  const opener = a['cross-origin-opener-policy'];
  const resource = a['cross-origin-resource-policy'];
  const observed = [opener, resource].filter(Boolean).join(' / ');
  const both = opener?.toLowerCase() === 'same-origin' && resource?.toLowerCase() === 'same-origin';
  return graded('cross-origin', opener ?? resource, both, observed);
}

/** The features the sentence on this check names: the page must turn both off. */
const FEATURES_OFF = ['camera', 'geolocation'];

/** @param {HeaderMap} a */
function permissions(a) {
  const value = a['permissions-policy'];
  const features = (value ?? '').split(/,\s*(?=[a-z-]+=)/i).map((part) => part.trim());
  const off = features.filter((part) => /=\(\s*\)$/.test(part)).map((part) => part.split('=')[0]);
  const met = FEATURES_OFF.every((feature) => off.includes(feature));
  return graded('permissions', value, met, off.length ? off.join(', ') : (value ?? ''));
}

/**
 * @param {HeaderMap} a
 * @param {HeaderMap} b
 */
function rateLimit(a, b) {
  const limit = a['x-ratelimit-limit'];
  const first = a['x-ratelimit-remaining'];
  const second = b['x-ratelimit-remaining'];
  if (limit === undefined || first === undefined) return result('rate-limit', 'missing', ABSENT);
  const counts = second === undefined ? first : `${first} \u2192 ${second}`;
  // Consecutive requests can reach different Worker isolates, each with its own counter, so the
  // check asks only that this request was counted. The drop between responses is shown, not required.
  const counted = Number(first) < Number(limit);
  return result('rate-limit', counted ? 'ok' : 'weak', `limit ${limit}, remaining ${counts}`);
}

/**
 * @param {HeaderMap} first - headers of the first response
 * @param {HeaderMap} second - headers of the second response
 * @returns {CheckResult[]} one result per check, in display order
 */
export function evaluateChecks(first, second) {
  return [
    cspDefault(first),
    cspNonce(first, second),
    cspStrictDynamic(first),
    frameAncestors(first),
    hsts(first),
    nosniff(first),
    referrer(first),
    crossOrigin(first),
    permissions(first),
    rateLimit(first, second),
  ];
}

/**
 * @param {string | null | undefined} value - Retry-After: delay seconds or an HTTP date
 * @param {number} nowMs
 * @returns {number | null} the wait in whole seconds, or null when the value is unusable
 */
export function parseRetryAfter(value, nowMs) {
  const text = (value ?? '').trim();
  if (/^\d+$/.test(text)) return Number(text);
  const at = Date.parse(text);
  return Number.isNaN(at) ? null : Math.max(0, Math.ceil((at - nowMs) / 1000));
}
