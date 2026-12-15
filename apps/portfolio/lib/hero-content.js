const { HERO_CONTENT, CASE_STUDIES } = require('./hero-content-data');
const { defaultOwnerIdentity } = require('./owner-identity');
const { breakJapanesePhrases } = require('./cards/text-breaks');
const { renderFeaturedCaseLinks } = require('./cards/case-studies');

const FEATURED_CAREER_ID = 'featured-career';

/** Widest proof-count text per locale; the slot reserves its width so the client count never reflows the chip. */
const PROOF_COUNT_SIZER = { ko: '근거 00건', en: '00 evidence items', ja: '00件の根拠' };

/**
 * @typedef {'ko' | 'en' | 'ja'} HeroLocale
 */

/**
 * @typedef {typeof HERO_CONTENT[HeroLocale] & { srTitle?: string }} HeroContent
 */

/**
 * @typedef {Object} HeroParts
 * @property {string} [portraitHtml]
 * @property {string} [trustHtml]
 * @property {string} [printPdfUrl]
 */

/**
 * @param {unknown} value
 * @returns {string}
 */
function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (character) =>
      /** @type {Record<string, string>} */ ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[character]
  );
}

/**
 * @param {string} [locale]
 * @returns {HeroContent}
 */
function heroContentFor(locale) {
  return HERO_CONTENT[/** @type {HeroLocale} */ (locale)] || HERO_CONTENT.ko;
}

/**
 * @param {HeroContent} content
 * @returns {string}
 */
function renderHeroTitle(content) {
  const srTitle = content.srTitle
    ? `<span class="sr-only"> ${escapeHtml(content.srTitle)}</span>`
    : '';
  return `<h1 class="hero-title" role="heading" aria-level="1">${escapeHtml(content.title)}${srTitle}</h1>`;
}

/**
 * @param {HeroContent} content
 * @returns {string}
 */
function renderProofList(content) {
  const items = content.proofItems
    .slice(0, 2)
    .map((item) => `<li>${escapeHtml(item)}</li>`)
    .join('');
  return `<ul class="hero-proof-list" aria-label="${escapeHtml(content.proofLabel)}">${items}</ul>`;
}

/**
 * @param {HeroContent} content
 * @param {string} contactEmail
 * @param {string} [locale]
 * @returns {string}
 */
function renderActions(content, contactEmail, locale) {
  const pdfPath = locale === 'en' || locale === 'ja' ? `/resume-${locale}.pdf` : '/resume.pdf';
  const [contact, , projects, pdf] = content.actions;
  const caseStudy = content.featuredCase;
  const caseHref = caseStudy ? `#${FEATURED_CAREER_ID}` : '#projects';
  const mailto = `mailto:${contactEmail}?subject=${encodeURIComponent(content.mailSubject)}`;
  return (
    `<div class="hero-cta" role="group" aria-label="${escapeHtml(content.actionsLabel)}">` +
    `<a href="${escapeHtml(mailto)}" class="link-subtle link-subtle--primary">${escapeHtml(contact)}</a>` +
    `<a href="${pdfPath}" download="${escapeHtml(content.downloadName)}" class="link-subtle">${escapeHtml(pdf)}</a>` +
    `<a href="${caseHref}" class="link-subtle link-subtle--quiet">${escapeHtml(caseStudy?.link || projects)}</a>` +
    '</div>'
  );
}

/**
 * @param {HeroContent} content
 * @param {HeroLocale} locale
 * @param {string} evidence
 * @returns {string}
 */
function renderRoleQuickPaths(content, locale, evidence) {
  const sizer = PROOF_COUNT_SIZER[/** @type {HeroLocale} */ (locale)] || PROOF_COUNT_SIZER.ko;
  const roles = content.quickRoles
    .map(([id, label, proof]) => {
      // No aria-label: the accessible name comes from the visible
      // label/count/proof spans (WCAG 2.5.3 Label in Name).
      return (
        `<button type="button" class="role-chip" data-role-filter="${escapeHtml(id)}" aria-pressed="false" disabled>` +
        `<span class="role-chip__label">${escapeHtml(label)}</span>` +
        `<span class="role-chip__count" data-sizer="${escapeHtml(sizer)}" aria-hidden="true"></span>` +
        '<span class="role-chip__separator" aria-hidden="true"></span>' +
        `<span class="role-chip__proof">${escapeHtml(proof)}</span>` +
        '</button>'
      );
    })
    .join('');
  const title = escapeHtml(content.quickTitle);
  return (
    `<section class="role-quick-paths" aria-label="${title}">` +
    '<div class="role-quick-paths__header">' +
    `<h3 class="role-quick-paths__title">${title}</h3>` +
    `<p class="role-quick-paths__desc">${escapeHtml(content.quickDesc)}</p>` +
    '</div>' +
    `<div class="role-quick-paths__controls" role="group" aria-label="${title}">${roles}</div>` +
    `${evidence}</section>`
  );
}

/**
 * @param {string} [locale]
 * @param {import('./owner-identity').OwnerIdentity} [identity] - contact owner; defaults to the master resume owner
 * @param {HeroParts} [parts]
 * @returns {string}
 */
function buildHeroContent(locale, identity = defaultOwnerIdentity(), parts = {}) {
  const content = heroContentFor(locale);
  const { portraitHtml = '', trustHtml = '' } = parts;
  const availability = `<p class="hero-availability">${escapeHtml(content.availability)}</p>`;
  const positioning =
    locale === 'ja'
      ? breakJapanesePhrases(escapeHtml(content.positioning))
      : escapeHtml(content.positioning);
  return [
    '<div class="hero-layout">',
    '<header class="hero-identity">',
    renderHeroTitle(content),
    `<p class="hero-role">${escapeHtml(content.role)}</p>`,
    `<p class="hero-positioning">${positioning}</p>`,
    renderActions(content, identity.email, locale),
    parts.printPdfUrl?.startsWith('https://')
      ? `<p class="print-resume-link">${escapeHtml(content.actions[3])} · <a href="${escapeHtml(parts.printPdfUrl)}">${escapeHtml(parts.printPdfUrl)}</a></p>`
      : '',
    renderProofList(content),
    trustHtml,
    '</header>',
    `<div class="hero-aside">${portraitHtml}${availability}</div>`,
    '</div>',
  ].join('');
}

/**
 * @param {string} [locale]
 * @returns {string}
 */
function buildFeaturedCareer(locale) {
  const caseStudy = heroContentFor(locale).featuredCase;
  if (!caseStudy) return '';
  const stages = caseStudy.stages
    .map(
      ([label, detail]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(detail)}</dd></div>`
    )
    .join('');
  return (
    `<article class="featured-career" aria-labelledby="${FEATURED_CAREER_ID}">` +
    `<h3 id="${FEATURED_CAREER_ID}" tabindex="-1">${escapeHtml(caseStudy.title)}</h3>` +
    `<dl class="project-case-notes">${stages}</dl>${renderFeaturedCaseLinks(locale || 'ko')}</article>`
  );
}

/**
 * @param {HeroLocale} locale
 * @param {{careers?: Array<{id?: string}>, projects?: Array<{id?: string}>}} data
 * @returns {string}
 */
function buildProjectRolePaths(locale = 'ko', data = {}) {
  const links = CASE_STUDIES.flatMap((item) => {
    const { evidence } = item;
    const sources = item.career ? data.careers : data.projects;
    if (!evidence || !sources?.some((entry) => entry.id === item.sourceId)) return [];
    const id = escapeHtml(item.id);
    const target = evidence.career
      ? `href="#career-${escapeHtml(item.sourceId)}"`
      : `href="#case-${id}" data-case-link="${id}"`;
    return [
      `<a ${target} data-evidence-for="${escapeHtml(evidence.topics.join(' '))}" hidden>${escapeHtml(evidence.labels[locale])}</a>`,
    ];
  });
  const evidence = links.length ? `<div class="role-evidence">${links.join('')}</div>` : '';
  return renderRoleQuickPaths(heroContentFor(locale), locale, evidence);
}

module.exports = { buildHeroContent, buildProjectRolePaths, buildFeaturedCareer };
