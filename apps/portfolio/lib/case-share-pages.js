const path = require('node:path');
const sharp = require('sharp');
const { casePath } = require('./cards/case-permalink');
const { escapeHtml } = require('./template-sanitizer');

/** @typedef {import('./cards/case-studies').SharedCase} SharedCase */
const ORIGIN = 'https://resume.jclee.me';
const LANGUAGES = { ko: '한국어', en: 'English', ja: '日本語' };
const BACK = { ko: '포트폴리오에서 보기', en: 'View in portfolio', ja: 'ポートフォリオで見る' };
const NAV_LABEL = { ko: '언어 선택', en: 'Language', ja: '言語選択' };
const OG_LOCALE = { ko: 'ko_KR', en: 'en_US', ja: 'ja_JP' };

/** @param {SharedCase} item @param {SharedCase[]} translations */
function renderCasePage(item, translations) {
  const { slug, locale } = item;
  const title = escapeHtml(item.title);
  const description = escapeHtml(item.description);
  const url = ORIGIN + casePath(slug, locale);
  const image = `${ORIGIN}/assets/social/og-image-case-${slug}.png`;
  const alternate = `${translations
    .map(
      (variant) =>
        `<link rel="alternate" hreflang="${OG_LOCALE[variant.locale].replace('_', '-')}" href="${ORIGIN}${casePath(slug, variant.locale)}">`
    )
    .join('')}<link rel="alternate" hreflang="x-default" href="${ORIGIN}${casePath(slug, 'ko')}">`;
  const links = translations
    .map(
      (variant) =>
        `<a href="${casePath(slug, variant.locale)}" lang="${variant.locale}" hreflang="${variant.locale}"${variant.locale === locale ? ' aria-current="page"' : ''}>${LANGUAGES[variant.locale]}</a>`
    )
    .join('');
  const home = locale === 'ko' ? '/' : `/${locale}/`;
  return `<!doctype html><html lang="${locale}" data-theme="dark"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#0f1115">
<link rel="icon" type="image/svg+xml" href="/assets/favicon.svg">
<link rel="icon" type="image/png" sizes="32x32" href="/assets/favicon-32x32.png">
<title>${title}</title><meta name="description" content="${description}">
<link rel="canonical" href="${url}">${alternate}
<meta property="og:type" content="article"><meta property="og:locale" content="${OG_LOCALE[locale]}">
<meta property="og:url" content="${url}"><meta property="og:title" content="${title}">
<meta property="og:description" content="${description}"><meta property="og:image" content="${image}">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${title}"><meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${title}"><meta name="twitter:description" content="${description}">
<meta name="twitter:image" content="${image}"><meta name="twitter:image:alt" content="${title}"></head>
<body><div class="shared-case page-shell"><header><a href="${home}#case-${escapeHtml(item.id)}">← ${BACK[locale]}</a><nav aria-label="${NAV_LABEL[locale]}">${links}</nav></header><main id="case-${escapeHtml(item.id)}">
<h1>${title}</h1><p class="case-study__period">${escapeHtml(item.period)}</p>${item.body}</main></div></body></html>`;
}

/** @param {string} slug @param {string} baseDir */
async function writePreview(slug, baseDir) {
  const security = slug === 'security-operations';
  const color = security ? '#86c7d2' : '#dcad83';
  const title = security ? 'SIEM  /  Webhook' : 'JSON  /  DTO';
  const diagram = security
    ? `<path d="M120 410h240m60 0h160q40 0 40-40v-25h150M580 410q40 0 40 40v25h150" fill="none" stroke="${color}" stroke-width="7"/>
       <circle cx="120" cy="410" r="23"/><rect x="357" y="380" width="60" height="60" rx="12"/>
       <text x="800" y="354">SMS</text><text x="800" y="485">Policy API</text>
       <text x="70" y="500">SIEM</text><text x="326" y="500">Webhook</text>`
    : `<rect x="72" y="300" width="1056" height="226" fill="none" stroke="${color}" stroke-width="3" rx="15"/>
       <path d="M72 412h1056" stroke="${color}" stroke-width="2"/>
       <text x="112" y="371">units × unitPriceKRW</text><text x="775" y="371">✓  KRW</text>
       <text x="112" y="478">units × priceKRW</text><text x="775" y="478">×  DTO</text>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630">
  <rect width="1200" height="630" fill="#121820"/><rect x="72" y="86" width="85" height="8" fill="${color}"/>
  <g font-family="sans-serif"><text x="72" y="209" fill="#f2f5f9" font-size="72" font-weight="bold">${title}</text>
  <g font-size="37" fill="${color}">${diagram}</g></g></svg>`;
  await sharp(Buffer.from(svg))
    .png()
    .toFile(path.join(baseDir, 'assets', 'social', `og-image-case-${slug}.png`));
}

/** @param {SharedCase[]} cases @param {string} baseDir */
async function buildCasePages(cases, baseDir) {
  /** @type {Record<string, string>} */
  const pages = {};
  for (const slug of new Set(cases.map((item) => item.slug))) {
    const translations = cases.filter((item) => item.slug === slug);
    await writePreview(slug, baseDir);
    for (const item of translations) {
      pages[casePath(slug, item.locale)] = renderCasePage(item, translations);
    }
  }
  return pages;
}

module.exports = { buildCasePages };
