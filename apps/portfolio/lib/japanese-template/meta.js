const { buildLanguageLink } = require('./nav.js');
const { HERO_CONTENT } = require('../hero-content-data');
const { defaultOwnerIdentity, escapeRegExp } = require('../owner-identity');
const { escapeHtml } = require('../template-sanitizer');

// Used when the content pack carries no hero role.
const DEFAULT_TITLE_ROLE = 'Security & Infrastructure Engineer';

const LANGUAGE_LINK_RE = /<a\b([^>]*\bhreflang="(ko|en|ja)"[^>]*)>\s*([^<]*?)\s*<\/a\s*>/g;

/**
 * Escape a value for use inside a JSON string literal embedded in an HTML script block.
 * @param {string} value
 * @returns {string}
 */
function escapeJsonString(value) {
  return JSON.stringify(value).slice(1, -1).replace(/</g, '\\u003c');
}

/**
 * Wrap a text in a replacer function so `$&`, `$1` and friends stay literal.
 * @param {string} text
 * @returns {() => string}
 */
function literal(text) {
  return () => text;
}

/**
 * @param {string} html
 * @param {import('../owner-identity').OwnerIdentity} [identity]
 * @returns {string}
 */
function applyJapaneseMeta(html, identity = defaultOwnerIdentity()) {
  const { nameKo, nameJa } = identity;
  const latinName = identity.nameEn;
  // The owner's career copy comes from the content pack, not tracked code.
  const { metaDescription, role } = /** @type {{ metaDescription?: string, role?: string }} */ (
    HERO_CONTENT.ja
  );
  const titleRole = role || DEFAULT_TITLE_ROLE;
  /**
   * Compose title and description with every identity/pack-derived value escaped by `escape`.
   * @param {(value: string) => string} escape
   */
  const compose = (escape) => {
    const title = `${escape(nameJa)} - ${titleRole}`;
    const description = metaDescription
      ? `${title.replace(' - ', ' — ')} ポートフォリオ。${escape(metaDescription)}`
      : `${title} ポートフォリオ`;
    return { title, description };
  };
  const { title, description } = compose(escapeHtml);
  const { title: jsonTitle, description: jsonDescription } = compose(escapeJsonString);
  const htmlName = escapeHtml(nameJa);
  const htmlLatin = escapeHtml(latinName);
  return html
    .replace(/<html lang="ko"/i, '<html lang="ja"')
    .replace(/<title>[^<]*<\/title>/i, literal(`<title>${title}</title>`))
    .replace(
      /<link rel="canonical" href="https:\/\/resume\.jclee\.me\/?" \/>/i,
      '<link rel="canonical" href="https://resume.jclee.me/ja/" />'
    )
    .replace(
      /<link rel="alternate" hreflang="en-US" href="https:\/\/resume\.jclee\.me\/en\/" \/>/i,
      (match) =>
        /hreflang="ja-JP"/i.test(html)
          ? match
          : `${match}\n    <link rel="alternate" hreflang="ja-JP" href="https://resume.jclee.me/ja/" />`
    )
    .replace(
      /<meta property="og:url" content="https:\/\/resume\.jclee\.me\/?" \/>/i,
      '<meta property="og:url" content="https://resume.jclee.me/ja/" />'
    )
    .replace(
      /<meta property="og:image" content="https:\/\/resume\.jclee\.me\/og-image\.(?:png|webp)" \/>/i,
      '<meta property="og:image" content="https://resume.jclee.me/og-image-ja.png" />'
    )
    .replace(
      /<meta property="og:image:type" content="[^"]*" \/>/i,
      '<meta property="og:image:type" content="image/png" />'
    )
    .replace(
      /<meta property="og:title" content="[^"]*" \/>/i,
      literal(`<meta property="og:title" content="${title}" />`)
    )
    .replace(
      /<meta property="og:image:locale" content="ko_KR" \/>/i,
      '<meta property="og:image:locale" content="ja_JP" />\n    <meta property="og:image:locale:alternate" content="ko_KR" />'
    )
    .replace(/\s*<meta property="og:image:locale:alternate" content="ja_JP" \/>/g, '')
    .replace(
      /<link rel="manifest" href="\/manifest\.json" \/>/i,
      '<link rel="manifest" href="/manifest_ja.json" />'
    )
    .replace(
      /<meta property="og:locale" content="ko_KR" \/>/i,
      '<meta property="og:locale" content="ja_JP" />\n    <meta property="og:locale:alternate" content="ko_KR" />'
    )
    .replace(/\s*<meta property="og:locale:alternate" content="ja_JP" \/>/g, '')
    .replace(
      /<meta name="twitter:url" content="https:\/\/resume\.jclee\.me\/?" \/>/i,
      '<meta name="twitter:url" content="https://resume.jclee.me/ja/" />'
    )
    .replace(
      /<meta name="twitter:image" content="https:\/\/resume\.jclee\.me\/og-image\.(?:png|webp)" \/>/i,
      '<meta name="twitter:image" content="https://resume.jclee.me/og-image-ja.png" />'
    )
    .replace(
      /<meta name="twitter:title" content="[^"]*" \/>/i,
      literal(`<meta name="twitter:title" content="${title}" />`)
    )
    .replace(
      new RegExp(escapeRegExp(`"name": "${nameKo} - ${titleRole}"`), 'g'),
      literal(`"name": "${jsonTitle}"`)
    )
    .replace(
      new RegExp(escapeRegExp(`"name": "${nameKo}"`), 'g'),
      literal(`"name": "${escapeJsonString(nameJa)}"`)
    )
    .replace(/"inLanguage": "ko-KR"/g, '"inLanguage": "ja-JP"')
    .replace(/"url": "https:\/\/resume\.jclee\.me\/"/g, '"url": "https://resume.jclee.me/ja/"')
    .replace(/"item": "https:\/\/resume\.jclee\.me\/"/g, '"item": "https://resume.jclee.me/ja/"')
    .replace(
      /"image": "https:\/\/resume\.jclee\.me\/og-image\.(?:png|webp)"/g,
      '"image": "https://resume.jclee.me/og-image-ja.png"'
    )
    .replace(
      new RegExp(escapeRegExp(`"name": "${titleRole} — 면접 제안 접수 중"`), 'g'),
      literal(`"name": "${escapeJsonString(titleRole)} — 面接依頼受付中"`)
    )
    .replace(
      /<meta\s+name="description"[\s\S]*?\/>/i,
      literal(`<meta name="description" content="${description}" />`)
    )
    .replace(
      /<meta\s+name="keywords"[\s\S]*?\/>/i,
      literal(
        `<meta name="keywords" content="${htmlName}, ${htmlLatin}, Security Automation, Security Infrastructure" />`
      )
    )
    .replace(
      /<meta\s+name="author"[\s\S]*?\/>/i,
      literal(`<meta name="author" content="${htmlName} (${htmlLatin})" />`)
    )
    .replace(
      /<meta\s+property="og:description"[\s\S]*?\/>/i,
      literal(`<meta property="og:description" content="${description}" />`)
    )
    .replace(
      /<meta\s+name="twitter:description"[\s\S]*?\/>/i,
      literal(`<meta name="twitter:description" content="${description}" />`)
    )
    .replace(/"description": "[^"]*"/g, literal(`"description": "${jsonDescription}"`))
    .replace(
      LANGUAGE_LINK_RE,
      /**
       * @param {string} _match
       * @param {string} attrs
       * @param {string} lang
       * @param {string} label
       * @returns {string}
       */
      (_match, attrs, lang, label) => buildLanguageLink(attrs, lang, label)
    );
}

module.exports = { applyJapaneseMeta };
