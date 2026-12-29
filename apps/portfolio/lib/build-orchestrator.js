const { ESCAPE_PATTERNS, TEMPLATE_CACHE } = require('./config');
const fs = require('fs');
const path = require('path');
const { extractStyleHashes, mergeHashes } = require('./csp-hash-generator');
const securityHeadersModule = require('./security-headers');
const { injectScriptNoncePlaceholder } = require('./templates');
const { readBuildInputs } = require('./file-reader');
const { processProjectData, encodeBinaryAssets } = require('./data-processor');
const { buildPortfolioPages, escapePortfolioPages } = require('./localized-page-builder');
const { buildAndWriteWorker } = require('./worker-writer');
const { escapeForTemplateLiteral } = require('./html-transformer');
const { buildJapaneseManifest } = require('./japanese-template');
const { resolveContentLastmod } = require('./content-lastmod');
const { ownerIdentityFromPortfolioData } = require('./owner-identity');
const { copySocialImages } = require('./build-static-assets');
const { buildCasePages } = require('./case-share-pages');
const { initHistogramBuckets } = require('./metrics');

/**
 * @typedef {{ log: (message: string) => void, warn: (message: string) => void, error: (message: string) => void, debug: (message: string) => void }} BuildLogger
 * @typedef {import('./file-reader').BuildInputs} BuildInputs
 */

/** @type {Array<{ source: string, asset: string, buffer: 'resumePdfBuffer' | 'resumeFullPdfBuffer' | 'resumeEnPdfBuffer' | 'resumeJaPdfBuffer' }>} */
const RESUME_PDFS = [
  { source: 'resume_final.pdf', asset: 'resume.pdf', buffer: 'resumePdfBuffer' },
  { source: 'resume_en.pdf', asset: 'resume-en.pdf', buffer: 'resumeEnPdfBuffer' },
  { source: 'resume_ja.pdf', asset: 'resume-ja.pdf', buffer: 'resumeJaPdfBuffer' },
  { source: 'resume_full_public.pdf', asset: 'resume-full.pdf', buffer: 'resumeFullPdfBuffer' },
];

const PRIVATE_OR_DUPLICATE_RESUME_KEYS = new Set([
  'platformVariants',
  'resumeEn',
  'projectsEn',
  'achievements',
  'coreCompetencies',
]);

/**
 * Strip internal job-platform sync variants, cross-locale duplicates, and retired
 * sections before embedding `/resume-data.json` into the public Worker.
 * @param {string} source
 */
function embedResumeJson(source) {
  const parsed = JSON.parse(source);
  const sanitized = Object.fromEntries(
    Object.entries(parsed).filter(([key]) => !PRIVATE_OR_DUPLICATE_RESUME_KEYS.has(key))
  );
  return escapeForTemplateLiteral(JSON.stringify(sanitized), ESCAPE_PATTERNS);
}

/** @param {BuildLogger} logger */
function copyResumePdfs(logger) {
  for (const pdf of RESUME_PDFS) {
    const source = path.resolve(__dirname, '../../../packages/data/resumes/master', pdf.source);
    const destination = path.resolve(__dirname, '../assets', pdf.asset);
    if (fs.existsSync(source)) {
      fs.copyFileSync(source, destination);
      logger.log(`✓ Copied ${pdf.asset} to assets\n`);
      continue;
    }
    logger.warn(`⚠ ${pdf.source} not found at SSoT, skipping copy\n`);
  }
}

/**
 * @param {BuildInputs} inputs
 * @param {BuildLogger} logger
 */
function assertResumePdfsAvailable(inputs, logger) {
  for (const pdf of RESUME_PDFS) {
    const buffer = inputs[pdf.buffer];
    if (buffer && buffer.length > 0) continue;
    const message =
      `${pdf.source} is missing or empty — /${pdf.asset} will be unavailable. ` +
      'Run `npm run sync:pdf` to regenerate public resume PDFs.';
    if (process.env.RESUME_PDF_STRICT === '1') {
      throw new Error(message);
    }
    logger.warn(`⚠️  ${message}`);
  }
}

/** @param {{ version: string, deployedAt: string }} options */
function buildInitialMetrics({ version, deployedAt }) {
  return {
    requests_total: 0,
    requests_success: 0,
    requests_error: 0,
    response_time_sum: 0,
    response_times: [],
    response_time_buckets: initHistogramBuckets(),
    vitals_received: 0,
    vitals_sum: { lcp: 0, inp: 0, fid: 0, cls: 0, fcp: 0, ttfb: 0 },
    web_vitals: { lcp: 0, inp: 0, cls: 0, fcp: 0, ttfb: 0, samples: 0 },
    cache_hits: 0,
    cache_misses: 0,
    geo_countries: {},
    geo_colos: {},
    worker_start_time: Date.now(),
    version,
    deployed_at: deployedAt,
  };
}

/**
 * @param {{ logger: BuildLogger, indexHtmlRaw: string, cssContent: string, projectData: { resume: unknown[], projects: unknown[] }, manifestJson: string, manifestEnJson: string }} summary
 */
function logInputSummary({
  logger,
  indexHtmlRaw,
  cssContent,
  projectData,
  manifestJson,
  manifestEnJson,
}) {
  logger.debug(`index.html size: ${indexHtmlRaw.length} bytes`);
  logger.debug(`styles.css size: ${cssContent.length} bytes`);
  logger.debug(
    `data.json: ${projectData.resume.length} resume items, ${projectData.projects.length} projects`
  );
  logger.debug(`manifest.json size: ${manifestJson.length} bytes`);
  logger.debug(`manifest_en.json size: ${manifestEnJson.length} bytes`);
  logger.log('✓ Source files loaded\n');
}

/**
 * @param {{ logger: BuildLogger, buildTime: string, workerSizeKB: string, styleHashes: string[], projectData: { resume: unknown[], projects: unknown[] }, deployedAt: string, gitSha: string, contentLastmod: string }} stats
 */
function logBuildStats({
  logger,
  buildTime,
  workerSizeKB,
  styleHashes,
  projectData,
  deployedAt,
  gitSha,
  contentLastmod,
}) {
  logger.log('✅ Improved worker.js generated successfully!');
  logger.log('\n📊 Build Statistics:');
  logger.log(`   - Build time: ${buildTime}s`);
  logger.log(`   - Worker size: ${workerSizeKB} KB`);
  logger.log(`   - Style hashes: ${styleHashes.length}`);
  logger.log('   - CSP mode: dynamic per-response nonce + strict-dynamic');
  logger.log(`   - Resume cards: ${projectData.resume.length}`);
  logger.log(`   - Project cards: ${projectData.projects.length}`);
  logger.log(`   - Template cache: ${TEMPLATE_CACHE.dataHash ? 'Active' : 'Empty'}`);
  logger.log(`   - Deployed at: ${deployedAt}`);
  logger.log(`   - Git SHA: ${gitSha}`);
  logger.log(`   - Content lastmod: ${contentLastmod}`);
}

/**
 * @param {{ baseDir: string, version: string, gitSha?: string, allowedEmails?: string[], logger: BuildLogger }} options
 * @returns {Promise<void>}
 */
async function runWorkerBuild({ baseDir, version, gitSha = 'unknown', allowedEmails, logger }) {
  const buildStartTime = Date.now();
  const inputs = await readBuildInputs({ baseDir, logger });
  assertResumePdfsAvailable(inputs, logger);
  const identity = ownerIdentityFromPortfolioData({
    ko: inputs.projectDataRaw,
    en: inputs.projectDataEnRaw,
    ja: inputs.projectDataJaRaw,
  });

  const { projectData, templates, sharedCases } = processProjectData({
    projectDataRaw: inputs.projectDataRaw,
    projectDataEnRaw: inputs.projectDataEnRaw,
    projectDataJaRaw: inputs.projectDataJaRaw,
    profilePhotoBuffer: inputs.profilePhotoBuffer,
    logger,
  });
  const assets = encodeBinaryAssets({
    ogImageBuffer: inputs.ogImageBuffer,
    ogImageEnBuffer: inputs.ogImageEnBuffer,
    ogImageJaBuffer: inputs.ogImageJaBuffer,
  });

  logInputSummary({ logger, projectData, ...inputs });
  copyResumePdfs(logger);
  copySocialImages(baseDir);
  const casePages = await buildCasePages(sharedCases, baseDir);

  const buildDeployedAt = process.env.DEPLOYED_AT || new Date().toISOString();
  const buildDeployedDate = buildDeployedAt.slice(0, 10);
  let pages = await buildPortfolioPages({
    indexHtmlRaw: inputs.indexHtmlRaw,
    indexEnHtmlRaw: inputs.indexEnHtmlRaw,
    cssContent: inputs.cssContent,
    templates,
    version,
    buildDeployedAt,
    buildDeployedDate,
    identity,
  });
  logger.log('✓ Localized HTML processed\n');

  const standaloneStyleTag = inputs.standaloneCssContent
    ? `<style>${inputs.standaloneCssContent}</style>`
    : '';
  const styleHashes = mergeHashes(
    extractStyleHashes(pages.indexHtml),
    extractStyleHashes(pages.indexEnHtml),
    extractStyleHashes(pages.indexJaHtml),
    standaloneStyleTag ? extractStyleHashes(standaloneStyleTag) : []
  );
  logger.log(`✓ CSP style hashes extracted: ${styleHashes.length} styles\n`);

  pages = {
    indexHtml: injectScriptNoncePlaceholder(pages.indexHtml),
    indexEnHtml: injectScriptNoncePlaceholder(pages.indexEnHtml),
    indexJaHtml: injectScriptNoncePlaceholder(pages.indexJaHtml),
  };
  logger.log('✓ CSP nonce placeholders injected into <script> tags\n');

  pages = escapePortfolioPages(pages, ESCAPE_PATTERNS);
  logger.log('✓ Template literals escaped\n');

  const deployedAt = process.env.DEPLOYED_AT || new Date().toISOString();
  const resolvedGitSha = gitSha || 'unknown';
  const contentLastmod = resolveContentLastmod();
  const { workerSizeKB } = buildAndWriteWorker({
    baseDir,
    deployedAt,
    casePages,
    standaloneStyle: standaloneStyleTag
      ? escapeForTemplateLiteral(standaloneStyleTag, ESCAPE_PATTERNS)
      : '',
    gitSha: resolvedGitSha,
    contentLastmod,
    indexHtml: pages.indexHtml,
    indexEnHtml: pages.indexEnHtml,
    indexJaHtml: pages.indexJaHtml,
    resumeDataJson: embedResumeJson(inputs.projectDataRaw),
    resumeDataEnJson: embedResumeJson(inputs.projectDataEnRaw),
    resumeDataJaJson: embedResumeJson(inputs.projectDataJaRaw),
    manifestJson: inputs.manifestJson,
    manifestEnJson: inputs.manifestEnJson,
    manifestJaJson: buildJapaneseManifest(inputs.manifestJson, identity),
    serviceWorker: inputs.serviceWorker,
    mainJs: inputs.mainJs,
    robotsTxt: inputs.robotsTxt?.replace('{{OWNER_NAME}}', () => identity.nameKo),
    sitemapXml: inputs.sitemapXml.replace(
      /<lastmod>[^<]*<\/lastmod>/g,
      `<lastmod>${contentLastmod}</lastmod>`
    ),
    ...assets,
    securityHeaders: securityHeadersModule.generateSecurityHeaders(styleHashes),
    staticSecurityHeaders: securityHeadersModule.generateStaticSecurityHeaders(),
    socialSecurityHeaders: securityHeadersModule.generateStaticSecurityHeaders({
      corp: 'cross-origin',
    }),
    metrics: buildInitialMetrics({ version, deployedAt }),
    rateLimitConfig: { windowSize: 60 * 1000, maxRequests: 30 },
    allowedEmails,
    contactEmail: identity.email,
    version,
  });

  if (parseFloat(workerSizeKB) > 1300) {
    logger.error(`❌ Worker size ${workerSizeKB}KB exceeds 1300KB sanity limit!`);
    process.exit(1);
  }

  logBuildStats({
    logger,
    buildTime: ((Date.now() - buildStartTime) / 1000).toFixed(2),
    workerSizeKB,
    styleHashes,
    projectData,
    deployedAt,
    gitSha: resolvedGitSha,
    contentLastmod,
  });
}

module.exports = { runWorkerBuild };
