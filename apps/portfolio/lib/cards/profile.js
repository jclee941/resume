'use strict';

const { escapeHtml } = require('../template-sanitizer');
const { formatAwardName } = require('./text-breaks');
const { projectAnchor } = require('./project-review');

/** @type {Record<string, Record<string, string>>} */
const LANGUAGE_LABELS = {
  ko: {
    Korean: '한국어',
    English: '영어',
    Native: '모국어',
    'Working proficiency (technical reading & writing)': '업무 수준 (기술 문서 읽기·쓰기)',
  },
  ja: {
    Korean: '韓国語',
    English: '英語',
    Native: 'ネイティブ',
    'Working proficiency (technical reading & writing)': 'ビジネスレベル（技術文書の読み書き）',
  },
};

const PROFILE_LABELS = {
  ko: {
    education: '학력',
    languages: '어학',
    awards: '수상',
    awardProject: '수상작 보기',
    openSource: '오픈소스',
    soloDeveloper: '단독 개발',
    military: '병역',
    photoAlt: (/** @type {string} */ name) => `${name} 증명사진`,
  },
  en: {
    education: 'Education',
    languages: 'Languages',
    awards: 'Awards',
    awardProject: 'View award-winning project',
    openSource: 'Open source',
    soloDeveloper: 'Solo developer',
    military: 'Military service',
    photoAlt: (/** @type {string} */ name) => `Photo of ${name}`,
  },
  ja: {
    education: '学歴',
    languages: '語学',
    awards: '受賞',
    awardProject: '受賞作品を見る',
    openSource: 'オープンソース',
    soloDeveloper: '個人開発',
    military: '兵役',
    photoAlt: (/** @type {string} */ name) => `${name}の証明写真`,
  },
};

/**
 * @typedef {Object} ProfileEducation
 * @property {string} school
 * @property {string} [major]
 * @property {string} [schoolType]
 * @property {string} [status]
 * @property {string} [startDate]
 * @property {string} [endDate]
 */

/**
 * @typedef {Object} ProfileLanguage
 * @property {string} name
 * @property {string} [level]
 * @property {string} [note]
 */

/**
 * @typedef {Object} ProfileAward
 * @property {string} [id]
 * @property {string} [projectId]
 * @property {string} name
 * @property {string} [organization]
 * @property {string} [year]
 */

/**
 * @typedef {Object} ProfileOssContribution
 * @property {string} [id]
 * @property {string} [name]
 * @property {string} [url]
 * @property {string} [description]
 * @property {string} [contribution]
 * @property {string[]} [techStack]
 * @property {string} [role]
 */

/**
 * @typedef {Object} ProfileMilitary
 * @property {string} [status]
 * @property {string} [period]
 */

/**
 * @typedef {Object} ProfileBentoData
 * @property {ProfileEducation} [education]
 * @property {ProfileLanguage[]} [languages]
 * @property {ProfileAward[]} [awards]
 * @property {{id?: string, title?: string}[]} [projects]
 * @property {ProfileOssContribution[]} [ossContributions]
 * @property {ProfileMilitary} [military]
 * @property {{ title?: string }} [hero]
 */

/**
 * @param {string} [locale]
 * @returns {typeof PROFILE_LABELS.ko}
 */
function profileLabels(locale) {
  return PROFILE_LABELS[/** @type {keyof typeof PROFILE_LABELS} */ (locale)] || PROFILE_LABELS.ko;
}

/**
 * Generate a compact "profile" bento block surfacing SSoT data that was
 * previously unsurfaced: education, languages, awards, OSS contributions,
 * military service. Rendered as clean mini cards with localized,
 * reader-facing labels (no terminal-style '>' prefixes).
 *
 * @param {ProfileBentoData | null | undefined} data - data.json (uses education, languages, awards,
 *   ossContributions, military).
 * @param {'ko'|'en'|'ja'} [locale='ko'] - Locale for card labels.
 * @returns {string} HTML for the profile bento, or '' if nothing to show.
 */
function generateProfileBento(data, locale = 'ko') {
  if (!data) return '';
  const labels = profileLabels(locale);
  const cards = [];

  // Education -> Languages -> Awards -> Military balance the 2x2 grid rows cleanly,
  // followed by full-width Open Source below.
  if (data.education && data.education.school) {
    const e = data.education;
    const isJa = locale === 'ja';
    const sep = isJa ? '・' : ' · ';
    const major = e.major ? `${sep}${escapeHtml(String(e.major))}` : '';
    const statusText = [e.schoolType, e.status].filter(Boolean).map(String).join(sep);
    const status = statusText
      ? isJa
        ? `<span class="profile-card__status">（${escapeHtml(statusText)}）</span>`
        : ` <span class="profile-card__status">(${escapeHtml(statusText)})</span>`
      : '';
    const end = e.endDate ? ` ~ ${escapeHtml(String(e.endDate))}` : '';
    const period = e.startDate ? ` ${escapeHtml(String(e.startDate))}${end}` : '';
    cards.push(`<div class="profile-card">
        <span class="profile-card__label">${labels.education}</span>
        <p class="profile-card__value">${escapeHtml(String(e.school))}${major}${status}${period}</p>
      </div>`);
  }

  // Languages
  if (Array.isArray(data.languages) && data.languages.length > 0) {
    const translations = LANGUAGE_LABELS[locale] || {};
    /** @param {string} value */
    const localize = (value) => (Object.hasOwn(translations, value) ? translations[value] : value);
    // One language per line; a trailing parenthetical never breaks inside itself.
    const langs = data.languages
      .map((l) => {
        const level = escapeHtml(localize(String(l.level || ''))).replace(
          /(\s*)([(\uff08][^)\uff09]*[)\uff09])$/,
          '$1<span class="profile-card__status">$2</span>'
        );
        return `${escapeHtml(localize(String(l.name)))} <span class="profile-card__muted">${level}</span>`;
      })
      .join('<br>');
    cards.push(`<div class="profile-card">
        <span class="profile-card__label">${labels.languages}</span>
        <p class="profile-card__value">${langs}</p>
      </div>`);
  }

  // Awards
  if (Array.isArray(data.awards) && data.awards.length > 0) {
    const items = data.awards
      .map((a) => {
        const org = a.organization
          ? ` <span class="profile-card__muted">${escapeHtml(String(a.organization))}</span>`
          : '';
        const year =
          a.year && !String(a.name).includes(String(a.year))
            ? ` (${escapeHtml(String(a.year))})`
            : '';
        const project = a.projectId && data.projects?.find((p) => p.id === a.projectId);
        const link = project
          ? ` <a class="award-project-link" href="#${escapeHtml(projectAnchor(project, 0))}">${labels.awardProject}<span class="sr-only"> · ${escapeHtml(project.title || a.name)}</span></a>`
          : '';
        return `<li>${formatAwardName(String(a.name))}${org}${year}${link}</li>`;
      })
      .join('');
    cards.push(`<div class="profile-card">
        <span class="profile-card__label">${labels.awards}</span>
        <ul class="profile-card__list">${items}</ul>
      </div>`);
  }

  // Military service
  if (data.military && data.military.status) {
    const m = data.military;
    const period = m.period
      ? ` <span class="profile-card__muted">${escapeHtml(String(m.period))}</span>`
      : '';
    cards.push(`<div class="profile-card">
        <span class="profile-card__label">${labels.military}</span>
        <p class="profile-card__value">${escapeHtml(String(m.status))}${period}</p>
      </div>`);
  }

  // OSS contributions
  if (Array.isArray(data.ossContributions) && data.ossContributions.length > 0) {
    const items = data.ossContributions
      .map((o) => {
        const name = escapeHtml(String(o.name || 'project'));
        const safeUrl = /^https?:\/\//.test(String(o.url)) ? String(o.url) : '#';
        const project = o.url
          ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener">${name}</a>`
          : name;
        const role = o.role === 'Solo developer' ? labels.soloDeveloper : o.role;
        const detail = [role, o.contribution || o.description].filter(Boolean).join(' · ');
        return detail
          ? `<li>${project}<span class="profile-card__muted">${escapeHtml(detail)}</span></li>`
          : `<li>${project}</li>`;
      })
      .join('');
    cards.push(`<div class="profile-card profile-card--oss">
        <span class="profile-card__label">${labels.openSource}</span>
        <ul class="profile-card__list">${items}</ul>
      </div>`);
  }

  if (cards.length === 0) return '';
  return `<div class="profile-bento">
      ${cards.join('\n      ')}
    </div>`;
}

module.exports = { generateProfileBento, profileLabels };
