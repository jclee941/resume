/**
 * Worker composition and file writing utilities
 * @module worker-writer
 */

const fs = require('fs');
const path = require('path');
const metricsModule = require('./metrics');
const authModule = require('./auth');
const { generateWorkerPreamble } = require('./worker-preamble');
const {
  generateFetchAndRateLimit,
  generatePageRoutes,
  generateStaticRoutes,
  generateHealthRoute,
  generateMetricsRoute,
  generateSeoRoutes,
  generate404,
  generateFaviconRedirect,
  generateErrorHandler,
} = require('./worker-routes');
const {
  generateAuthRoutes,
  generateControlRoutes,
  generateCfStatsRoute,
  generateVitalsRoute,
  generateTrackRoute,
  generateAnalyticsRoute,
  generateCspViolationRoute,
  generateMetricsPostRoute,
  generateMetricsGetRoute,
} = require('./routes');

/**
 * @typedef {Object} WorkerOptions
 * @property {string} deployedAt
 * @property {string} indexHtml
 * @property {string} [indexEnHtml]
 * @property {string} [indexJaHtml]
 * @property {Record<string,string>} [casePages]
 * @property {string} [standaloneStyle]
 * @property {string} [resumeDataJson]
 * @property {string} [resumeDataEnJson]
 * @property {string} [resumeDataJaJson]
 * @property {string} manifestJson
 * @property {string} [manifestEnJson]
 * @property {string} [manifestJaJson]
 * @property {string} serviceWorker
 * @property {string} mainJs
 * @property {string} robotsTxt
 * @property {string} sitemapXml
 * @property {string} ogImageBase64
 * @property {string} [ogImageEnBase64]
 * @property {string} [ogImageJaBase64]
 * @property {Record<string, unknown>} [securityHeaders]
 * @property {Record<string, unknown>} [staticSecurityHeaders]
 * @property {Record<string, unknown>} [socialSecurityHeaders]
 * @property {Record<string, unknown>} [metrics]
 * @property {Record<string, unknown>} [rateLimitConfig]
 * @property {string} [contentLastmod]
 * @property {string[]} [allowedEmails]
 * @property {string} [contactEmail]
 * @property {string} version
 * @property {string} [gitSha]
 */

/**
 * Build complete worker source code.
 * @param {WorkerOptions} options - Worker generation options.
 * @returns {string} Worker source code.
 */
function buildWorkerCode(options) {
  const preambleOpts = {
    deployedAt: options.deployedAt,
    indexHtml: options.indexHtml,
    indexEnHtml: options.indexEnHtml || options.indexHtml,
    indexJaHtml: options.indexJaHtml || options.indexHtml,
    casePages: options.casePages,
    standaloneStyle: options.standaloneStyle || '',
    resumeDataJson: options.resumeDataJson || '{}',
    resumeDataEnJson: options.resumeDataEnJson || options.resumeDataJson || '{}',
    resumeDataJaJson: options.resumeDataJaJson || options.resumeDataJson || '{}',
    manifestJson: options.manifestJson,
    manifestEnJson: options.manifestEnJson || options.manifestJson,
    manifestJaJson: options.manifestJaJson || options.manifestJson,
    serviceWorker: options.serviceWorker,
    mainJs: options.mainJs,
    robotsTxt: options.robotsTxt,
    sitemapXml: options.sitemapXml,
    ogImageBase64: options.ogImageBase64,
    ogImageEnBase64: options.ogImageEnBase64 || options.ogImageBase64,
    ogImageJaBase64: options.ogImageJaBase64 || options.ogImageBase64,
    securityHeadersJson: JSON.stringify(options.securityHeaders, null, 2),
    staticSecurityHeadersJson: options.staticSecurityHeaders
      ? JSON.stringify(options.staticSecurityHeaders, null, 2)
      : undefined,
    socialSecurityHeadersJson: options.socialSecurityHeaders
      ? JSON.stringify(options.socialSecurityHeaders, null, 2)
      : undefined,
    metricsJson: JSON.stringify(options.metrics, null, 2),
    initHistogramBucketsStr: metricsModule.initHistogramBuckets.toString(),
    observeHistogramStr: metricsModule.observeHistogram.toString(),
    generateHistogramLinesStr: metricsModule.generateHistogramLines.toString(),
    generateMetricsStr: metricsModule.generateMetrics.toString(),
    rateLimitConfigJson: JSON.stringify(options.rateLimitConfig),
    authHelpersStr: authModule.generateAuthHelpers(),
  };

  const contentLastmod = options.contentLastmod || new Date().toISOString().slice(0, 10);
  const contentLastmodExport = `export const CONTENT_LASTMOD = ${JSON.stringify(contentLastmod)};\n`;
  return (
    contentLastmodExport +
    generateWorkerPreamble(preambleOpts) +
    generateFetchAndRateLimit() +
    generatePageRoutes() +
    generateAuthRoutes({ allowedEmailsJson: JSON.stringify(options.allowedEmails) }) +
    generateControlRoutes() +
    generateCfStatsRoute() +
    generateStaticRoutes() +
    generateHealthRoute({
      version: options.version,
      deployedAt: options.deployedAt,
      gitSha: options.gitSha || 'unknown',
    }) +
    generateMetricsRoute() +
    generateVitalsRoute() +
    generateTrackRoute() +
    generateAnalyticsRoute() +
    generateCspViolationRoute() +
    generateMetricsPostRoute() +
    generateMetricsGetRoute() +
    generateSeoRoutes({ contactEmail: options.contactEmail }) +
    generateFaviconRedirect() +
    generate404() +
    generateErrorHandler({ version: options.version })
  );
}

/**
 * Write generated worker code to worker.js.
 * @param {{baseDir: string, workerCode: string}} options - Output options.
 */
function writeWorkerFile({ baseDir, workerCode }) {
  fs.writeFileSync(path.join(baseDir, 'worker.js'), workerCode);
}

/**
 * Build, write, and report size for worker output.
 * @param {{baseDir: string} & WorkerOptions} options - Worker generation options.
 * @returns {{workerCode: string, workerSizeKB: string}} Worker output data.
 */
function buildAndWriteWorker(options) {
  const workerCode = buildWorkerCode(options);
  writeWorkerFile({ baseDir: options.baseDir, workerCode });

  return {
    workerCode,
    workerSizeKB: (Buffer.byteLength(workerCode, 'utf-8') / 1024).toFixed(2),
  };
}

module.exports = {
  buildWorkerCode,
  writeWorkerFile,
  buildAndWriteWorker,
};
