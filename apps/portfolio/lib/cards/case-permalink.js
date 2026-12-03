const LABELS = {
  ko: '이 사례 공유 페이지',
  en: 'Share this case',
  ja: 'この事例の共有ページ',
};

/** @param {string} slug @param {'ko'|'en'|'ja'} locale */
function casePath(slug, locale) {
  const prefix = locale === 'ko' ? '' : `/${locale}`;
  return `${prefix}/cases/${slug}/`;
}

/** @param {string} slug @param {'ko'|'en'|'ja'} locale */
function casePermalink(slug, locale) {
  return `<a class="case-permalink project-link-btn" href="${casePath(slug, locale)}">${LABELS[locale]}</a>`;
}

module.exports = { casePath, casePermalink };
