/**
 * HTML transformation utilities for worker generation
 * The current KO/EN/JA tri-source HTML shells are preserved until localized
 * metadata and body sections share one locale-aware template contract.
 * @module html-transformer
 */

const { minify } =
  /** @type {(id: string) => { minify: (html: string, options?: Record<string, unknown>) => Promise<string> }} */ (
    require
  )('html-minifier-terser');
const { buildJapaneseTemplate } = require('./japanese-template/index.js');
const { injectEarlyScript } = require('./progressive-enhancement');

const EXTERNAL_SRI = {
  GOOGLE_GSI: 'sha384-Li3+JwrJUjnnr4ZvOP9SRczNCfPkOLWRVCzUTrD2TOhgQLBfRKs5Q5/lxh2tWguw',
};

/**
 * @param {string} html
 * @returns {string}
 */
function applyExternalSri(html) {
  return html.replace(
    /<script\s+src="https:\/\/accounts\.google\.com\/gsi\/client"\s+async\s+defer><\/script>/g,
    `<script src="https://accounts.google.com/gsi/client" async defer integrity="${EXTERNAL_SRI.GOOGLE_GSI}" crossorigin="anonymous" referrerpolicy="no-referrer"></script>`
  );
}

/**
 * @typedef {Object} PlaceholderOptions
 * @property {string} cssContent - Bundled CSS.
 * @property {string} [heroContentHtml] - Hero section.
 * @property {string} [resumeDescriptionHtml] - Resume description.
 * @property {string} resumeCardsHtml - Resume cards.
 * @property {string} [fullResumeDownloadHtml]
 * @property {string} projectCardsHtml - Project cards.
 * @property {string} [projectRolePathsHtml] - Role filter chips above the project list.
 * @property {string} [projectMoreHtml] - Disclosure button after the project list.
 * @property {string} [labDemosHtml] - Lab section tabs and demo panels.
 * @property {string} [skillDomainsHtml] - Server-rendered skill domain cards.
 * @property {string} [projectSchemasHtml] - Project JSON-LD schemas.
 * @property {string} infrastructureCardsHtml - Infrastructure cards.
 * @property {string} [certCardsHtml] - Certification cards.
 * @property {string} skillsHtml - Skills list.
 * @property {string} contactGridHtml - Contact grid.
 * @property {string} [resumePdfUrl] - Resume PDF URL.
 * @property {string} [resumeDocxUrl] - Resume DOCX URL.
 * @property {string} [resumeMdUrl] - Resume markdown URL.
 * @property {string} [aboutContentHtml] - About section.
 * @property {string} [profileBentoHtml] - Profile bento section.
 * @property {string} [achievementsHtml] - Achievements section.
 * @property {string} [expertiseHtml] - Expertise section.
 * @property {string} [coverLetterHtml] - Cover letter section.
 * @property {string} [buildVersion] - Build version.
 * @property {string} [buildDeployedAt] - Build deployed timestamp.
 * @property {string} [buildDeployedDate] - Build deployed date string.
 */

/**
 * Replace known HTML placeholders.
 * @param {string} html - Raw HTML template.
 * @param {PlaceholderOptions} options - Placeholder values.
 * @returns {string} HTML with placeholders replaced.
 */
function injectPlaceholders(html, options) {
  return html
    .replace('/* CSS_PLACEHOLDER */', options.cssContent)
    .replace('<!-- CSS_PLACEHOLDER -->', options.cssContent)
    .replace('<!-- HERO_CONTENT_PLACEHOLDER -->', options.heroContentHtml || '')
    .replace('<!-- RESUME_DESCRIPTION_PLACEHOLDER -->', options.resumeDescriptionHtml || '')
    .replace('<!-- RESUME_CARDS_PLACEHOLDER -->', options.resumeCardsHtml)
    .replace('<!-- FULL_RESUME_DOWNLOAD_PLACEHOLDER -->', options.fullResumeDownloadHtml || '')
    .replace('<!-- PROJECT_CARDS_PLACEHOLDER -->', options.projectCardsHtml)
    .replace('<!-- PROJECT_ROLE_PATHS_PLACEHOLDER -->', options.projectRolePathsHtml || '')
    .replace('<!-- PROJECT_MORE_PLACEHOLDER -->', options.projectMoreHtml || '')
    .replace('<!-- LAB_DEMOS_PLACEHOLDER -->', options.labDemosHtml || '')
    .replace('<!-- SKILL_RADAR_PLACEHOLDER -->', options.skillDomainsHtml || '')
    .replace('<!-- PROJECT_SCHEMAS_PLACEHOLDER -->', options.projectSchemasHtml || '')
    .replace('<!-- INFRASTRUCTURE_CARDS_PLACEHOLDER -->', options.infrastructureCardsHtml)
    .replace('<!-- CERTIFICATION_CARDS_PLACEHOLDER -->', options.certCardsHtml || '')
    .replace('<!-- SKILLS_LIST_PLACEHOLDER -->', options.skillsHtml)
    .replace('<!-- CONTACT_GRID_PLACEHOLDER -->', options.contactGridHtml)
    .replace('<!-- RESUME_PDF_URL -->', options.resumePdfUrl || '')
    .replace('<!-- RESUME_DOCX_URL -->', options.resumeDocxUrl || '')
    .replace('<!-- RESUME_MD_URL -->', options.resumeMdUrl || '')
    .replace('<!-- ABOUT_CONTENT_PLACEHOLDER -->', options.aboutContentHtml || '')
    .replace('<!-- PROFILE_BENTO_PLACEHOLDER -->', options.profileBentoHtml || '')
    .replace('<!-- ACHIEVEMENTS_PLACEHOLDER -->', options.achievementsHtml || '')
    .replace('<!-- EXPERTISE_PLACEHOLDER -->', options.expertiseHtml || '')
    .replace('<!-- COVER_LETTER_PLACEHOLDER -->', options.coverLetterHtml || '')
    .replace(/<!-- BUILD_VERSION_PLACEHOLDER -->/g, options.buildVersion || '')
    .replace(/<!-- BUILD_DEPLOYED_AT_PLACEHOLDER -->/g, options.buildDeployedAt || '')
    .replace(
      /<!-- BUILD_CACHE_KEY_PLACEHOLDER -->/g,
      `${options.buildVersion || '0'}-${String(options.buildDeployedAt || '')
        .replace(/[^0-9]/g, '')
        .slice(0, 14)}`
    )
    .replace(
      /<span class="footer-build__deployed"\s*>/g,
      options.buildDeployedAt
        ? `<span class="footer-build__deployed" title="${options.buildDeployedAt}">`
        : '<span class="footer-build__deployed">'
    )
    .replace(/<!-- BUILD_DEPLOYED_DATE_PLACEHOLDER -->/g, options.buildDeployedDate || '');
}

/**
 * Minify generated HTML.
 * @param {string} html - HTML content.
 * @returns {Promise<string>} Minified HTML.
 */
async function minifyHtml(html) {
  return minify(html, {
    collapseWhitespace: true,
    removeComments: true,
    minifyCSS: { level: 0 },
    minifyJS: true,
  });
}

/**
 * Escape HTML for safe JavaScript template literal embedding.
 * CRITICAL: Escape order matters: backslash first, then backtick and dollar-brace.
 * @param {string} html - HTML content.
 * @param {{BACKSLASH: RegExp, BACKTICK: RegExp, DOLLAR_BRACE: RegExp}} escapePatterns - Escape patterns.
 * @returns {string} Escaped HTML.
 */
function escapeForTemplateLiteral(html, escapePatterns) {
  return html
    .replace(escapePatterns.BACKSLASH, '\\\\')
    .replace(escapePatterns.BACKTICK, '\\`')
    .replace(escapePatterns.DOLLAR_BRACE, () => '\\${');
}

/**
 * Build and minify localized HTML page from template data.
 * @param {string} html - Raw HTML template.
 * @param {PlaceholderOptions} options - Placeholder replacement values.
 * @returns {Promise<string>} Minified HTML page.
 */
async function buildLocalizedHtml(html, options) {
  const injected = injectPlaceholders(html, options);
  return minifyHtml(injectEarlyScript(applyExternalSri(injected)));
}

module.exports = {
  buildJapaneseTemplate,
  injectPlaceholders,
  minifyHtml,
  escapeForTemplateLiteral,
  buildLocalizedHtml,
};
