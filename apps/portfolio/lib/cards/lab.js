/**
 * Lab section: the intro, the tab row and one panel frame per demo. This module alone renders
 * the tab and panel frame markup; each demo module supplies only its copy and panel body.
 * @module cards/lab
 */

const { escapeHtml } = require('../template-sanitizer');
const { pick, renderSentence } = require('./lab-common');

/** @typedef {import('./lab-common').LabDemo} LabDemo */
/** @typedef {import('./lab-common').LabLocale} LabLocale */
/** @typedef {import('./lab-common').LabCopy} LabCopy */

/** @type {LabDemo[]} */
const LAB_DEMOS = [
  require('./lab-firewall'),
  require('./lab-detection'),
  require('./lab-headers'),
  require('./lab-vpn'),
  require('./lab-audit'),
];

/** @type {LabCopy} */
const INTRO = {
  ko: '브라우저에서\u00a0바로\u00a0동작하는\u00a0데모입니다. 방화벽·탐지·VPN·감사\u00a0데모의\u00a0상황은 합성\u00a0예시이며, 응답\u00a0헤더\u00a0점검은 이\u00a0사이트에 실제\u00a0요청을\u00a0보냅니다.',
  en: 'These demos run in your browser. Firewall, detection, VPN and audit scenarios are synthetic examples; the header check sends real requests to this site.',
  ja: 'ブラウザー上でそのまま動くデモです。ファイアウォール・検知・VPN・監査のシナリオは\u200b架空の例です。ヘッダー点検は\u200bこのサイトに\u200b実際のリクエストを送ります。',
};

/** @type {LabCopy} */
const TABLIST_LABEL = { ko: '데모 선택', en: 'Choose a demo', ja: 'デモの選択' };

/**
 * A tab rendered disabled; lab-tabs.js enables it once it binds.
 * @param {LabDemo} demo
 * @param {boolean} selected
 * @param {LabLocale} locale
 * @returns {string}
 */
function renderTab(demo, selected, locale) {
  return (
    `<button type="button" class="lab-tab" id="lab-tab-${demo.id}" role="tab" ` +
    `aria-selected="${selected}" aria-controls="lab-${demo.id}" tabindex="${selected ? 0 : -1}" ` +
    `data-selected="${selected}" disabled>${escapeHtml(pick(demo.tabLabel, locale))}</button>`
  );
}

/**
 * @param {LabDemo} demo
 * @param {boolean} selected
 * @param {LabLocale} locale
 * @param {import('./projects').Project[]} projects
 * @returns {string}
 */
function renderPanel(demo, selected, locale, projects) {
  return (
    `<div class="lab-panel" id="lab-${demo.id}" role="tabpanel" ` +
    `aria-labelledby="lab-tab-${demo.id}" data-selected="${selected}">` +
    `<h3 class="lab-panel__title">${renderSentence(demo.title, locale)}</h3>` +
    `<p class="lab-panel__desc">${renderSentence(demo.description, locale)}</p>` +
    `<div class="lab-panel__body">${demo.renderBody(locale, projects)}</div></div>`
  );
}

/**
 * Server-rendered lab content for the `#lab` section: the first tab is selected and every tab
 * is disabled until scripts bind it.
 * @param {LabLocale} locale
 * @param {import('./projects').Project[]} [projects] - Public project cards for this locale.
 * @returns {string}
 */
function generateLabDemos(locale, projects = []) {
  const tabs = LAB_DEMOS.map((demo, index) => renderTab(demo, index === 0, locale)).join('');
  const panels = LAB_DEMOS.map((demo, index) =>
    renderPanel(demo, index === 0, locale, projects)
  ).join('');
  return (
    `<p class="lab-intro">${renderSentence(INTRO, locale)}</p>` +
    '<div class="lab"><div class="lab-tabs" role="tablist" ' +
    `aria-label="${escapeHtml(pick(TABLIST_LABEL, locale))}">${tabs}</div>${panels}</div>`
  );
}

module.exports = { generateLabDemos };
