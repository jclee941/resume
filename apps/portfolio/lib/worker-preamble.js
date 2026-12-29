/**
 * Worker preamble generator - constants, metrics, and utility functions.
 * Extracted from generate-worker.js template literal (L357-454).
 * @module worker-preamble
 */

const { buildWorkerRuntimeHelpers } = require('./worker-runtime-helpers');

/**
 * @typedef {Object} WorkerPreambleOpts
 * @property {string} deployedAt - ISO timestamp of deployment
 * @property {string} indexHtml - Escaped HTML content (Korean)
 * @property {string} indexEnHtml - Escaped HTML content (English)
 * @property {string} indexJaHtml - Escaped HTML content (Japanese)
 * @property {Record<string,string>} [casePages]
 * @property {string} [standaloneStyle] - Escaped minimal stylesheet tag for standalone case and 404 pages
 * @property {string} resumeDataJson - Escaped portfolio data JSON (Korean)
 * @property {string} resumeDataEnJson - Escaped portfolio data JSON (English)
 * @property {string} resumeDataJaJson - Escaped portfolio data JSON (Japanese)
 * @property {string} manifestJson - Escaped manifest.json content (Korean)
 * @property {string} manifestEnJson - Escaped manifest.json content (English)
 * @property {string} manifestJaJson - Escaped manifest.json content (Japanese)
 * @property {string} serviceWorker - Escaped service worker JS
 * @property {string} mainJs - Escaped main.js content
 * @property {string} robotsTxt - Escaped robots.txt content
 * @property {string} sitemapXml - Escaped sitemap.xml content
 * @property {string} ogImageBase64 - Base64 OG image (Korean)
 * @property {string} ogImageEnBase64 - Base64 OG image (English)
 * @property {string} ogImageJaBase64 - Base64 OG image (Japanese)
 * @property {string} securityHeadersJson - JSON.stringify'd security headers (pretty)
 * @property {string} [staticSecurityHeadersJson] - JSON.stringify'd non-HTML baseline security headers
 * @property {string} [socialSecurityHeadersJson] - JSON.stringify'd cross-origin social preview headers
 * @property {string} metricsJson - JSON.stringify'd initial metrics (pretty)
 * @property {string} initHistogramBucketsStr - initHistogramBuckets function source
 * @property {string} [observeHistogramStr] - observeHistogram function source
 * @property {string} generateHistogramLinesStr - generateHistogramLines function source
 * @property {string} generateMetricsStr - generateMetrics function source
 * @property {string} rateLimitConfigJson - JSON.stringify'd rate limit config
 * @property {string} authHelpersStr - Generated auth helper code
 */

/**
 * Generate the worker preamble code (constants, metrics, logging, auth).
 * @param {WorkerPreambleOpts} opts - Build-time values to interpolate
 * @returns {string} Worker preamble code
 */
function generateWorkerPreamble(opts) {
  const pages = [
    opts.indexHtml,
    opts.indexEnHtml || opts.indexHtml,
    opts.indexJaHtml || opts.indexHtml,
  ];
  const styles = pages.flatMap((page) => page.match(/<style>[\s\S]*?<\/style>/g) || []);
  const sharedStyle = styles
    .filter((style, index) => styles.indexOf(style) < index)
    .sort((a, b) => b.length - a.length)[0];
  const fontStyle = styles.find((style) => style.includes('@font-face')) || '';
  const [ko, en, ja] = sharedStyle
    ? pages.map((page) => page.replaceAll(sharedStyle, () => '${PORTFOLIO_STYLE}'))
    : pages;
  const standaloneStyle = opts.standaloneStyle
    ? `const PORTFOLIO_STANDALONE_STYLE = \`${opts.standaloneStyle}\`;\n`
    : sharedStyle
      ? 'const PORTFOLIO_STANDALONE_STYLE = PORTFOLIO_STYLE;\n'
      : '';
  return `// Cloudflare Worker - Auto-generated (IMPROVED VERSION)
// Generated: ${opts.deployedAt}
// Features: Template caching, JSDoc types, link helper, constants, rate limiting

${fontStyle ? `const PORTFOLIO_FONT_STYLE = \`${fontStyle}\`;\n` : ''}${sharedStyle ? `const PORTFOLIO_STYLE = \`${sharedStyle}\`;\n` : ''}${standaloneStyle}const INDEX_HTML = \`${ko}\`;
const INDEX_EN_HTML = \`${en}\`;
const INDEX_JA_HTML = \`${ja}\`;
const CASE_PAGES = ${JSON.stringify(opts.casePages || {})};
const RESUME_DATA_JSON = \`${opts.resumeDataJson}\`;
const RESUME_DATA_EN_JSON = \`${opts.resumeDataEnJson}\`;
const RESUME_DATA_JA_JSON = \`${opts.resumeDataJaJson}\`;

const MANIFEST_JSON = \`${opts.manifestJson}\`;
const MANIFEST_EN_JSON = \`${opts.manifestEnJson}\`;
const MANIFEST_JA_JSON = \`${opts.manifestJaJson}\`;
const SERVICE_WORKER = \`${opts.serviceWorker}\`;
const MAIN_JS = \`${opts.mainJs}\`;

// SEO files
const ROBOTS_TXT = \`${opts.robotsTxt}\`;
export const SITEMAP_XML = ${JSON.stringify(opts.sitemapXml)};
const OG_IMAGE_BASE64 = '${opts.ogImageBase64}';
const OG_IMAGE_EN_BASE64 = '${opts.ogImageEnBase64}';
const OG_IMAGE_JA_BASE64 = '${opts.ogImageJaBase64}';

const CSP_NONCE_PLACEHOLDER = '__CSP_NONCE__';

const SECURITY_HEADERS = ${opts.securityHeadersJson};
const STATIC_SECURITY_HEADERS = ${
    opts.staticSecurityHeadersJson ||
    JSON.stringify({
      'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'X-Permitted-Cross-Domain-Policies': 'none',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
    })
  };
const SOCIAL_SECURITY_HEADERS = ${
    opts.socialSecurityHeadersJson ||
    JSON.stringify({
      'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'X-Permitted-Cross-Domain-Policies': 'none',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    })
  };

function generateCspNonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function applyNonceToHeaders(baseHeaders, nonce) {
  const headers = { ...baseHeaders };
  if (typeof headers['Content-Security-Policy'] === 'string') {
    headers['Content-Security-Policy'] = nonce
      ? headers['Content-Security-Policy'].split(CSP_NONCE_PLACEHOLDER).join(nonce)
      : headers['Content-Security-Policy']
          .split(" 'nonce-" + CSP_NONCE_PLACEHOLDER + "'")
          .join('')
          .split("'nonce-" + CSP_NONCE_PLACEHOLDER + "'")
          .join('');
  }
  return headers;
}

function applyNonceToHtml(html, nonce) {
  return html.split(CSP_NONCE_PLACEHOLDER).join(nonce);
}

const CACHE_POLICIES = {
  html: { 'Cache-Control': 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400' },
  static: { 'Cache-Control': 'public, max-age=31536000, immutable' },
  api: { 'Cache-Control': 'no-store, no-cache, must-revalidate' },
};

// Metrics
const metrics = ${opts.metricsJson};

// Histogram bucket boundaries (Prometheus standard)
const HISTOGRAM_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

${opts.initHistogramBucketsStr}

${opts.observeHistogramStr || 'function observeHistogram() {}'}

function recordDuration(ms) {
  const duration = Math.max(0, Number(ms) || 0);
  metrics.response_time_sum += duration;
  if (Array.isArray(metrics.response_times)) {
    metrics.response_times.push(duration);
    if (metrics.response_times.length > 200) metrics.response_times.shift();
  }
  if (metrics.response_time_buckets) {
    observeHistogram(metrics.response_time_buckets, duration / 1000);
  }
}

${opts.generateHistogramLinesStr}

${opts.generateMetricsStr}

${buildWorkerRuntimeHelpers()}

${opts.authHelpersStr}
`;
}

module.exports = { generateWorkerPreamble };
