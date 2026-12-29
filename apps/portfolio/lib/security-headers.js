// Per-response nonce placeholder. The runtime replaces it with a freshly generated
// random nonce (16 bytes base64) on each HTML response. Cloudflare's auto-injected
// JS Detections script also picks up this nonce, eliminating the need for static hash allowlists.
const CSP_NONCE_PLACEHOLDER = '__CSP_NONCE__';

const CLOUDFLARE_STYLE_HASHES = ["'sha256-b/NzXPDoe2isM/MKIj3ExOIXdb0mbKWzX0VnJlT7jvY='"];

const CLOUDFLARE_ANALYTICS = {
  script: 'https://static.cloudflareinsights.com',
  connect: 'https://cloudflareinsights.com',
};

/**
 * Cache control strategies for different resource types
 * @type {Object.<string, string>}
 */
const CACHE_STRATEGIES = {
  // HTML pages - short cache with revalidation
  HTML: 'public, max-age=3600, must-revalidate',
  // Static assets (images, fonts) - long cache, immutable
  STATIC: 'public, max-age=31536000, immutable',
  // Documents (PDF, DOCX) - medium cache
  DOCUMENT: 'public, max-age=86400',
  // API endpoints - no cache
  API: 'no-cache, no-store, must-revalidate',
  // Service Worker - always revalidate
  SW: 'max-age=0, must-revalidate',
};

/**
 * @param {string} nonce
 * @returns {string}
 */
function buildScriptSrc(nonce) {
  return ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", CLOUDFLARE_ANALYTICS.script].join(' ');
}

/**
 * @param {string[]} styleHashes
 * @param {{ nonce?: string }} [options]
 */
function generateSecurityHeaders(styleHashes, options = {}) {
  const nonce = options.nonce || CSP_NONCE_PLACEHOLDER;
  const scriptSrc = buildScriptSrc(nonce);
  const styleSrc = `'self' ${styleHashes.join(' ')} ${CLOUDFLARE_STYLE_HASHES.join(' ')}`;

  const cspDirectives = [
    "default-src 'none'",
    `script-src ${scriptSrc}`,
    `script-src-elem ${scriptSrc}`,
    `style-src ${styleSrc}`,
    `style-src-elem ${styleSrc}`,
    `connect-src 'self' https://www.google-analytics.com ${CLOUDFLARE_ANALYTICS.connect}`,
    "img-src 'self' https: data:",
    'report-to csp',
    'report-uri /api/csp-violation',
    "font-src 'self'",
    "manifest-src 'self'",
    "worker-src 'self'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
    'upgrade-insecure-requests',
  ];

  const cspReportOnly = [
    "require-trusted-types-for 'script'",
    // resume-script-url: service worker (main.js); resume-analytics: deferred gtag loader.
    'trusted-types resume-script-url resume-analytics',
    'report-to csp',
  ].join('; ');

  return {
    'Content-Type': 'text/html;charset=UTF-8',
    'Content-Security-Policy': cspDirectives.join('; '),
    'Content-Security-Policy-Report-Only': cspReportOnly,
    // Modern reporting collector (replaces the deprecated Report-To header).
    'Reporting-Endpoints': 'csp="/api/csp-violation"',
    // Cross-origin isolation is MONITORED, not enforced: the page embeds GTM
    // and Cloudflare Insights and needs no cross-origin-isolated APIs
    // (SharedArrayBuffer/threaded WASM). Enforcing COEP would break those
    // embeds for zero functional gain. COOP is already enforced below.
    'Cross-Origin-Embedder-Policy-Report-Only': 'require-corp; report-to="csp"',
    'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'X-Permitted-Cross-Domain-Policies': 'none',
    'X-XSS-Protection': '0',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Origin-Agent-Cluster': '?1',
    'Cache-Control': CACHE_STRATEGIES.HTML,
    'Permissions-Policy':
      'accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()',
  };
}

/**
 * Minimal security headers for non-HTML responses (JSON, JS, text, images, PDFs, redirects).
 * Avoids attaching HTML-only CSP style hashes, Trusted Types, COEP/COOP, and Permissions-Policy
 * to binary or data responses, and lets public social previews opt into cross-origin CORP.
 * @param {{ corp?: 'same-origin' | 'cross-origin' }} [options]
 */
function generateStaticSecurityHeaders(options = {}) {
  return {
    'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'X-Permitted-Cross-Domain-Policies': 'none',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Cross-Origin-Resource-Policy': options.corp || 'same-origin',
  };
}

/**
 * Get cache headers for specific resource type
 * @param {string} resourceType - Type of resource (HTML, STATIC, DOCUMENT, API, SW)
 * @returns {{ 'Cache-Control': string }} Cache headers object
 */
function getCacheHeaders(resourceType) {
  const cacheControl = CACHE_STRATEGIES[resourceType] || CACHE_STRATEGIES.HTML;
  return { 'Cache-Control': cacheControl };
}

module.exports = {
  generateSecurityHeaders,
  generateStaticSecurityHeaders,
  getCacheHeaders,
  CACHE_STRATEGIES,
  CSP_NONCE_PLACEHOLDER,
};
