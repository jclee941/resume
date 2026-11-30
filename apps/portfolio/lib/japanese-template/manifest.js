const { HERO_CONTENT } = require('../hero-content-data');
const { defaultOwnerIdentity } = require('../owner-identity');

const DEFAULT_ROLE = 'Security Engineer';

const JA_SHORTCUTS = [
  {
    name: '経歴',
    short_name: '経歴',
    description: '経歴セクションを見る',
    url: '/ja/#resume',
    icons: [{ src: '/assets/icon-192.png', sizes: '192x192' }],
  },
  {
    name: 'プロジェクト',
    short_name: 'プロジェクト',
    description: 'プロジェクトポートフォリオを見る',
    url: '/ja/#projects',
    icons: [{ src: '/assets/icon-192.png', sizes: '192x192' }],
  },
  {
    name: '連絡先',
    short_name: '連絡先',
    description: '連絡先・お問い合わせ情報',
    url: '/ja/#contact',
    icons: [{ src: '/assets/icon-192.png', sizes: '192x192' }],
  },
];

/**
 * Synthesize the Japanese PWA manifest from the base manifest and Japanese hero metadata.
 * @param {string} manifestJson
 * @param {import('../owner-identity').OwnerIdentity} [identity]
 * @returns {string}
 */
function buildJapaneseManifest(manifestJson, identity = defaultOwnerIdentity()) {
  if (!manifestJson) return manifestJson;
  let base;
  try {
    base = JSON.parse(manifestJson);
  } catch {
    return manifestJson;
  }
  if (!base || typeof base !== 'object') return manifestJson;

  const jaHero = /** @type {{ role?: string, metaDescription?: string }} */ (HERO_CONTENT.ja || {});
  const jaManifest = {
    ...base,
    name: `${identity.nameJa} - ${jaHero.role || DEFAULT_ROLE}`,
    description: jaHero.metaDescription || base.description,
    start_url: '/ja/',
    lang: 'ja-JP',
    scope: '/ja/',
    shortcuts: JA_SHORTCUTS,
  };
  return JSON.stringify(jaManifest, null, 2);
}

module.exports = { buildJapaneseManifest };
