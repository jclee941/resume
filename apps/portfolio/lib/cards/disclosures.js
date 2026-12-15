const { escapeHtml } = require('../template-sanitizer');

/**
 * @typedef {'ko' | 'en' | 'ja'} Locale
 * @typedef {{ more: string, less: string }} DisclosureLabels
 */

const COVER_FOLD_MIN_HIDDEN = 2;
const ABOUT_FOLD_VISIBLE = 2;
const ABOUT_FOLD_MIN_HIDDEN = 2;

/**
 * Server-rendered disclosure button; the client binds behaviour to it and never creates it.
 * @param {{ className: string, controls: string, labels: DisclosureLabels, inner?: string, names?: DisclosureLabels, closedTemplate?: string }} options
 * @returns {string}
 */
function renderDisclosureButton({ className, controls, labels, inner, names, closedTemplate }) {
  const label = inner || escapeHtml(labels.more);
  const name = names
    ? ` aria-label="${escapeHtml(names.more)}" data-name-closed="${escapeHtml(names.more)}" data-name-open="${escapeHtml(names.less)}"`
    : '';
  return (
    `<button type="button" class="${className}" disabled aria-expanded="false" aria-controls="${controls}"${name}${closedTemplate ? ` data-label-closed-template="${escapeHtml(closedTemplate)}"` : ''} ` +
    `data-label-closed="${escapeHtml(labels.more)}" data-label-open="${escapeHtml(labels.less)}">${label}</button>`
  );
}

/**
 * @param {number | string} extra
 * @param {Locale} locale
 * @returns {DisclosureLabels}
 */
function projectMoreLabels(extra, locale) {
  if (locale === 'en') {
    return {
      more: `Show ${extra} more projects`,
      less: 'Show fewer',
    };
  }
  if (locale === 'ja') {
    return {
      more: `他${extra}件のプロジェクトを表示`,
      less: '閉じる',
    };
  }
  return {
    more: `프로젝트 ${extra}개 더 보기`,
    less: '접기',
  };
}

/**
 * The "show more projects" disclosure that follows the project list.
 * @param {string} projectCardsHtml
 * @param {Locale} locale
 * @returns {string}
 */
function generateProjectMore(projectCardsHtml = '', locale) {
  const extra = (projectCardsHtml.match(/data-project-extra="true"/g) || []).length;
  if (extra === 0) return '';
  const button = renderDisclosureButton({
    className: 'project-more-btn',
    controls: 'project-list',
    labels: projectMoreLabels(extra, locale),
    closedTemplate: projectMoreLabels('{count}', locale).more,
  });
  return `<div class="project-more">${button}</div>`;
}

/**
 * @param {number} count
 * @param {Locale} locale
 * @returns {DisclosureLabels}
 */
function coverFoldLabels(count, locale) {
  if (locale === 'en') {
    return { more: `Read the remaining ${count} paragraphs`, less: 'Fold the cover letter' };
  }
  if (locale === 'ja') return { more: `残り${count}段落を読む`, less: 'カバーレターを閉じる' };
  return { more: `나머지 ${count}개 문단 읽기`, less: '커버레터 접기' };
}

/**
 * Folds every cover-letter paragraph after the first behind a server-rendered toggle.
 * @param {string} coverLetterHtml
 * @param {Locale} locale
 * @returns {string}
 */
function withCoverLetterFold(coverLetterHtml = '', locale) {
  const hidden = (coverLetterHtml.match(/class="cover-letter__para"/g) || []).length - 1;
  if (hidden < COVER_FOLD_MIN_HIDDEN || !coverLetterHtml.includes('</ol>')) return coverLetterHtml;
  const id = 'cover-letter-paragraphs';
  const button = renderDisclosureButton({
    className: 'cover-letter__toggle',
    controls: id,
    labels: coverFoldLabels(hidden, locale),
  });
  return coverLetterHtml
    .replace(
      '<ol class="cover-letter__paragraphs">',
      `<ol class="cover-letter__paragraphs" id="${id}" data-fold>`
    )
    .replace('</ol>', `</ol>${button}`);
}

/**
 * @param {number} count
 * @param {Locale} locale
 * @returns {DisclosureLabels}
 */
function aboutFoldLabels(count, locale) {
  if (locale === 'en') {
    return { more: `Show ${count} more highlights`, less: 'Show fewer' };
  }
  if (locale === 'ja') return { more: `他${count}件のハイライトを表示`, less: '閉じる' };
  return { more: `하이라이트 ${count}개 더 보기`, less: '접기' };
}

/**
 * Keep the first two highlights visible before expanding the full narrative.
 * @param {string} aboutContentHtml
 * @param {Locale} locale
 * @returns {string}
 */
function withAboutFold(aboutContentHtml = '', locale) {
  const hidden = (aboutContentHtml.match(/<li>/g) || []).length - ABOUT_FOLD_VISIBLE;
  if (hidden < ABOUT_FOLD_MIN_HIDDEN || !aboutContentHtml.includes('</ul>')) {
    return aboutContentHtml;
  }
  const id = 'about-highlights';
  const button = renderDisclosureButton({
    className: 'about-more-btn',
    controls: id,
    labels: aboutFoldLabels(hidden, locale),
  });
  return aboutContentHtml
    .replace('<ul class="about-list">', `<ul class="about-list" id="${id}" data-fold>`)
    .replace('</ul>', `</ul>${button}`);
}

module.exports = {
  renderDisclosureButton,
  generateProjectMore,
  withCoverLetterFold,
  withAboutFold,
};
