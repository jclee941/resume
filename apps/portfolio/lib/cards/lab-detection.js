/**
 * Detection rule tuning demo (`#lab-detection`): copy and panel body. lab.js renders the tab and panel frame.
 * @module cards/lab-detection
 */

const { escapeHtml } = require('../template-sanitizer');
const { pick, renderNoScriptNote, renderSentence } = require('./lab-common');
const { publicDetectionRulesUrl } = require('./project-links');
const text = require('./lab-detection-copy');

/** @typedef {import('./lab-common').LabLocale} LabLocale */
/** @typedef {import('./lab-common').LabCopy} LabCopy */

const WINDOWS = [1, 5, 15, 30, 60];
const PRESETS = ['default', 'spray', 'wide'];
const MODES = ['count', 'distinct'];
const SOURCES = [
  { id: 'brute', address: '198.51.100.23', truth: 'attack' },
  { id: 'spray', address: '203.0.113.77', truth: 'attack' },
  { id: 'slow', address: '192.0.2.44', truth: 'attack' },
  { id: 'typo', address: '10.20.3.15', truth: 'benign' },
  { id: 'svc', address: '10.30.0.40', truth: 'benign' },
  { id: 'nat', address: '192.0.2.200', truth: 'benign' },
];
const DEFAULT_SPL = [
  'index=auth action=failure',
  '| bin _time span=5m',
  '| stats count AS failures dc(user) AS users BY _time, src',
  '| where failures >= 10',
  '',
  'alert.suppress = 1',
  'alert.suppress.fields = src',
  'alert.suppress.period = 30m',
].join('\n');

/**
 * @param {LabCopy} copy
 * @param {LabLocale} locale
 * @returns {string}
 */
const t = (copy, locale) => escapeHtml(pick(copy, locale));

/**
 * @param {string} name - Value of `data-group`, read by the browser module.
 * @param {string} label
 * @param {string} options
 * @returns {string}
 */
const group = (name, label, options) =>
  `<fieldset class="lab-group" data-group="${name}">` +
  `<legend class="lab-field__label lab-group__label">${label}</legend>` +
  `<div class="lab-group__options">${options}</div></fieldset>`;

/**
 * @param {string} attribute - Data attribute that names the option.
 * @param {string} value
 * @param {string} label
 * @param {boolean} pressed
 * @returns {string}
 */
const option = (attribute, value, label, pressed) =>
  `<button type="button" class="lab-option" data-${attribute}="${value}" data-value="${value}" ` +
  `aria-pressed="${pressed}" disabled>${label}</button>`;

/**
 * @param {string} name
 * @param {string} label
 * @param {boolean} on
 * @returns {string}
 */
const toggle = (name, label, on) =>
  `<button type="button" class="lab-switch" role="switch" data-toggle="${name}" ` +
  `aria-checked="${on}" disabled><span class="lab-switch__track" aria-hidden="true"></span>` +
  `<span>${label}</span></button>`;

/**
 * @param {LabLocale} locale
 * @returns {string}
 */
function renderControls(locale) {
  const c = text.controls;
  const presets = PRESETS.map((id) =>
    option('preset', id, t(text.presets[id], locale), id === 'default')
  ).join('');
  const windows = WINDOWS.map((n) => option('window', String(n), String(n), n === 5)).join('');
  const modes = MODES.map((id) =>
    option('mode', id, t(text.modes[id], locale), id === 'count')
  ).join('');
  const threshold =
    '<div class="lab-field lab-det__threshold">' +
    `<label class="lab-field__label" for="lab-det-threshold">${t(c.threshold, locale)}</label>` +
    '<div class="lab-det__range"><input type="range" id="lab-det-threshold" name="threshold" ' +
    'min="2" max="40" step="1" value="10" disabled>' +
    '<output class="lab-token lab-det__value" for="lab-det-threshold" data-threshold-value>10</output>' +
    '</div></div>';
  const switches = `<div class="lab-det__switches">${toggle(
    'exception',
    renderSentence(c.exception, locale),
    false
  )}${toggle('suppression', renderSentence(c.suppression, locale), true)}</div>`;
  return [
    '<div class="lab-det__controls">',
    group('preset', t(c.preset, locale), presets),
    group('window', t(c.window, locale), windows),
    group('mode', t(c.mode, locale), modes),
    threshold,
    switches,
    '</div>',
  ].join('');
}

/**
 * @param {{ id: string, address: string, truth: string }} source
 * @param {LabLocale} locale
 * @returns {string}
 */
function renderRow(source, locale) {
  const truth = t(text.truth[source.truth], locale);
  const grid = [0, 15, 30, 45, 60]
    .map((m) => `<line class="lab-det-track__grid" x1="${m}" x2="${m}" y1="0" y2="12"/>`)
    .join('');
  return (
    `<li class="lab-det-row" data-source="${source.id}" data-truth="${source.truth}">` +
    '<div class="lab-det-row__info">' +
    `<span class="lab-token lab-det-row__addr">${source.address}</span>` +
    '<span class="lab-verdict lab-det-row__outcome"></span>' +
    `<span class="lab-det-row__what">${renderSentence(text.activity[source.id], locale)}</span>` +
    `<span class="lab-det-row__truth">${truth}</span></div>` +
    '<svg class="lab-det-track" viewBox="0 0 60 12" preserveAspectRatio="none" ' +
    `aria-hidden="true" focusable="false">${grid}` +
    '<g data-layer="buckets"></g><g data-layer="marks"></g><g data-layer="alerts"></g></svg></li>'
  );
}

/**
 * @param {LabLocale} locale
 * @returns {string}
 */
function renderOutput(locale) {
  const axis = [0, 15, 30, 45, 60].map((m) => `<span class="lab-det-axis__tick">${m}</span>`);
  // Japanese sentences follow each other without a space.
  const summaryParts = ['attacks', 'false', 'alerts']
    .map((part) => `<span data-summary-part="${part}"></span>`)
    .join(locale === 'ja' ? '' : ' ');
  const summaryTemplates = Object.entries(text.summary)
    .map(([id, copy]) => `data-t-${id}="${t(copy, locale)}"`)
    .join(' ');
  const labels = Object.entries(text.outcomes)
    .map(([id, copy]) => `data-label-${id}="${t(copy, locale)}"`)
    .join(' ');
  return (
    `<div class="lab-result" role="status" data-summary ${summaryTemplates}>` +
    `<p class="lab-result__reason" data-summary-text>${summaryParts}</p></div>` +
    `<ul class="lab-det-rows" aria-label="${t(text.sourcesLabel, locale)}" ${labels}>` +
    `<li class="lab-det-axis" aria-hidden="true"><span></span><span class="lab-det-axis__scale">${axis.join('')}</span></li>${SOURCES.map(
      (source) => renderRow(source, locale)
    ).join('')}</ul>` +
    `<p class="lab-note">${renderSentence(text.legend, locale)}</p>` +
    `<p class="lab-field__label">${t(text.splLabel, locale)}</p>` +
    `<pre class="lab-code" data-spl>${escapeHtml(DEFAULT_SPL)}</pre>`
  );
}

module.exports = {
  id: 'detection',
  tabLabel: {
    ko: '탐지\u00a0룰',
    en: 'Detection',
    ja: '検知ルール',
  },
  title: {
    ko: '탐지\u00a0룰\u00a0튜닝',
    en: 'Detection rule tuning',
    ja: '検知ルールのチューニング',
  },
  description: {
    ko: '임계값과\u00a0시간\u00a0창을\u00a0조절해, 같은\u00a0로그에서\u00a0잡히는\u00a0공격과 경보가\u00a0울리는\u00a0정상\u00a0활동을 확인합니다.',
    en: 'Adjust the threshold and the time window to see which attacks the rule catches and which normal activity it alerts on.',
    ja: 'しきい値と時間幅を調整して、同じログでどの攻撃を検知し、どの操作で誤検知するかを確かめます。',
  },
  /**
   * @param {LabLocale} locale
   * @param {import('./projects').Project[]} [projects]
   * @returns {string}
   */
  renderBody(locale, projects = []) {
    const url = projects.map(publicDetectionRulesUrl).find(Boolean);
    const source = url
      ? `<p><a class="project-link-btn" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${t(text.rulesLink, locale)}<span aria-hidden="true"> ↗</span><span class="sr-only"> ${t(text.newTab, locale)}</span></a></p>`
      : '';
    return renderNoScriptNote(locale) + renderControls(locale) + renderOutput(locale) + source;
  },
};
