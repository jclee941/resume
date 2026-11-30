/**
 * Firewall policy simulator demo (`#lab-firewall`): copy and panel body. lab.js renders the tab and panel frame.
 * @module cards/lab-firewall
 */

const { escapeHtml } = require('../template-sanitizer');
const { pick, renderEarlierLabel, renderNoScriptNote, renderSentence } = require('./lab-common');
const { COPY } = require('./lab-firewall-copy');
const { RULES, IMPLICIT_NAME, SAMPLES } = require('./lab-firewall-policy');

/** @typedef {import('./lab-common').LabLocale} LabLocale */
/** @typedef {import('./lab-firewall-policy').PolicyRule} PolicyRule */

const PROTOCOLS = ['tcp', 'udp', 'icmp'];

/**
 * @param {LabLocale} locale
 * @returns {(key: string) => string} escaped copy for a key
 */
function copier(locale) {
  return (key) => escapeHtml(pick(COPY[key], locale));
}

/**
 * @param {PolicyRule} rule
 * @returns {string}
 */
function serviceText(rule) {
  if (rule.protocol === 'any') return 'any';
  return rule.ports.length ? `${rule.protocol}/${rule.ports.join(',')}` : rule.protocol;
}

/**
 * @param {LabLocale} locale
 * @returns {string}
 */
function renderSamples(locale) {
  const t = copier(locale);
  const buttons = SAMPLES.map(
    (sample, index) =>
      `<button type="button" class="lab-option" data-sample="${sample.id}" ` +
      `data-value="${sample.id}" data-source="${sample.source}" ` +
      `data-destination="${sample.destination}" data-protocol="${sample.protocol}" ` +
      `data-port="${sample.port}" aria-pressed="${index === 0}" disabled>` +
      `<span class="lab-fw__sample"><span>${escapeHtml(pick(sample.from, locale))}</span> ` +
      `<span>→\u00a0${escapeHtml(pick(sample.to, locale))}</span></span></button>`
  ).join('');
  return (
    '<fieldset class="lab-group">' +
    `<legend class="lab-field__label lab-group__label">${t('samples')}</legend>` +
    `<div class="lab-group__options lab-fw__samples">${buttons}</div></fieldset>`
  );
}

/**
 * @typedef {Object} TextField
 * @property {string} name
 * @property {string} label
 * @property {string} value
 * @property {string} message - Cause shown beside the field when its value is invalid.
 * @property {boolean} [numeric]
 */

/**
 * @param {TextField} field
 * @returns {string}
 */
function renderTextField({ name, label, value, message, numeric = false }) {
  return (
    `<div class="lab-field lab-fw__field--${name}">` +
    `<label class="lab-field__label" for="lab-fw-${name}">${label}</label>` +
    `<input id="lab-fw-${name}" name="${name}" type="text"${numeric ? ' inputmode="numeric"' : ''} ` +
    `value="${value}" placeholder="${value}" autocomplete="off" spellcheck="false" disabled>` +
    `<p class="lab-field__error" id="lab-fw-error-${name}" data-error-for="${name}" ` +
    `data-message="${message}"></p></div>`
  );
}

/**
 * @param {LabLocale} locale
 * @returns {string}
 */
function renderForm(locale) {
  const t = copier(locale);
  const first = SAMPLES[0];
  const options = PROTOCOLS.map(
    (protocol) =>
      `<option value="${protocol}"${protocol === first.protocol ? ' selected' : ''}>${protocol}</option>`
  ).join('');
  const address = t('errorAddress');
  const fields = [
    renderTextField({ name: 'source', label: t('source'), value: first.source, message: address }),
    renderTextField({
      name: 'destination',
      label: t('destination'),
      value: first.destination,
      message: address,
    }),
    '<div class="lab-field lab-fw__field--protocol">' +
      `<label class="lab-field__label" for="lab-fw-protocol">${t('protocol')}</label>` +
      `<select id="lab-fw-protocol" name="protocol" disabled>${options}</select></div>`,
    renderTextField({
      name: 'port',
      label: t('port'),
      value: String(first.port),
      message: t('errorPort'),
      numeric: true,
    }),
  ];
  return (
    `<form class="lab-fw__form" data-lab-form novalidate>${fields.join('')}` +
    `<button type="submit" class="link-subtle lab-fw__submit" disabled>${t('submit')}</button></form>`
  );
}

/**
 * @param {LabLocale} locale
 * @returns {string}
 */
function renderResult(locale) {
  const t = copier(locale);
  return (
    '<div class="lab-result" data-result role="status" data-verdict="neutral" data-decided-by="" ' +
    `data-t-allow="${t('allow')}" data-t-deny="${t('deny')}" data-t-reason="${t('reason')}" ` +
    `data-t-reason-implicit="${t('reasonImplicit')}">` +
    `${renderEarlierLabel(locale, 'p')}<span class="lab-verdict" data-verdict="neutral">${t('idle')}</span>` +
    '<p class="lab-result__reason"></p></div>'
  );
}

/**
 * The accessible name of an icon-only control and its tooltip (tooltip.css). The tooltip shows
 * the action alone, because the row already names the rule.
 * @param {LabLocale} locale
 * @param {string} key
 * @param {string} name
 * @returns {string}
 */
function controlName(locale, key, name) {
  const action = escapeHtml(pick(COPY[key], locale));
  return `aria-label="${action}: ${escapeHtml(name)}" data-tooltip data-tooltip-label="${action}"`;
}

/** Trace labels, by the table attribute the browser module reads each one from. */
const STATE_KEYS = {
  'data-t-match': 'stateMatch',
  'data-t-no-match-source': 'stateSource',
  'data-t-no-match-destination': 'stateDestination',
  'data-t-no-match-service': 'stateService',
  'data-t-not-evaluated': 'stateSkipped',
  'data-t-disabled': 'stateDisabled',
};

/**
 * A trace cell holds every trace label, hidden, under the one it shows (lab-firewall.css), so the
 * column is as wide as its longest label whatever the trace says.
 * @param {LabLocale} locale
 * @returns {string}
 */
function stateCell(locale) {
  const t = copier(locale);
  const sizes = Object.values(STATE_KEYS)
    .map((key) => `<span class="lab-fw__state-size" aria-hidden="true">${t(key)}</span>`)
    .join('');
  return `<span class="lab-fw__state"><span data-slot="state"></span>${sizes}</span>`;
}

/**
 * @param {PolicyRule} rule
 * @param {LabLocale} locale
 * @returns {string}
 */
function renderRuleRow(rule, locale) {
  const t = copier(locale);
  const name = pick(rule.name, locale);
  const cell = (/** @type {string} */ label, /** @type {string} */ html) =>
    `<td data-label="${t(label)}">${html}</td>`;
  const token = (/** @type {string} */ text) => `<span class="lab-token">${text}</span>`;
  const route = (/** @type {string} */ from, /** @type {string} */ to) =>
    `<span class="lab-fw__route"><span class="lab-token lab-fw__addr">${from}</span><span class="lab-token lab-fw__addr lab-fw__addr--to">${to}</span></span>`;
  const controls =
    '<div class="lab-fw__controls-row">' +
    `<button type="button" class="lab-fw__move" data-action="up" ${controlName(locale, 'moveUp', name)} disabled></button>` +
    `<button type="button" class="lab-fw__move" data-action="down" ${controlName(locale, 'moveDown', name)} disabled></button>` +
    `<button type="button" class="lab-switch" role="switch" data-action="toggle" aria-checked="${rule.enabled}" ` +
    `${controlName(locale, 'enabled', name)} disabled><span class="lab-switch__track" aria-hidden="true"></span></button></div>`;
  return (
    `<tr data-rule="${rule.id}" data-source="${rule.source}" data-destination="${rule.destination}" ` +
    `data-protocol="${rule.protocol}" data-ports="${rule.ports.join(',')}" ` +
    `data-action-kind="${rule.action}" data-enabled="${rule.enabled}">${cell(
      'colRule',
      `<span class="lab-fw__name" data-slot="name">${renderSentence(rule.name, locale)}</span>`
    )}${cell('colRoute', route(rule.source, rule.destination))}${cell(
      'colService',
      token(serviceText(rule))
    )}${cell('colAction', t(rule.action))}${cell(
      'colState',
      stateCell(locale)
    )}${cell('colOrder', controls)}</tr>`
  );
}

/**
 * @param {LabLocale} locale
 * @returns {string}
 */
function renderPolicy(locale) {
  const t = copier(locale);
  const stateAttrs = Object.entries(STATE_KEYS)
    .map(([attr, key]) => `${attr}="${t(key)}"`)
    .join(' ');
  const heads = ['colRule', 'colRoute', 'colService', 'colAction', 'colState', 'colOrder'];
  const implicit =
    `<tr data-rule="implicit-deny" data-action-kind="deny"><td data-label="${t('colRule')}">` +
    `<span class="lab-fw__name" data-slot="name">${renderSentence(IMPLICIT_NAME, locale)}</span></td>` +
    `<td data-label="${t('colRoute')}"><span class="lab-fw__route"><span class="lab-token lab-fw__addr">any</span>` +
    '<span class="lab-token lab-fw__addr lab-fw__addr--to">any</span></span></td>' +
    `<td data-label="${t('colService')}"><span class="lab-token">any</span></td>` +
    `<td data-label="${t('colAction')}">${t('deny')}</td>` +
    `<td data-label="${t('colState')}">${stateCell(locale)}</td>` +
    `<td data-label="${t('colOrder')}"><span class="lab-note">${t('fixed')}</span></td></tr>`;
  return (
    '<div class="lab-fw__policy"><div class="lab-fw__policy-head">' +
    `<p class="lab-field__label" id="lab-fw-policy">${renderSentence(COPY.policy, locale)}</p>` +
    `<button type="button" class="link-subtle" data-action="reset" disabled>${t('reset')}</button></div>` +
    `<table class="lab-table lab-fw__table" aria-labelledby="lab-fw-policy" ${stateAttrs}>` +
    `<thead><tr>${heads.map((key) => `<th scope="col">${t(key)}</th>`).join('')}</tr></thead>` +
    `<tbody>${RULES.map((rule) => renderRuleRow(rule, locale)).join('')}${implicit}</tbody></table>${renderFindings(
      locale
    )}</div>`
  );
}

/**
 * @param {LabLocale} locale
 * @returns {string}
 */
function renderFindings(locale) {
  const t = copier(locale);
  return (
    `<p class="lab-field__label" id="lab-fw-check">${t('check')}</p>` +
    '<ul class="lab-fw__findings" data-findings aria-labelledby="lab-fw-check" ' +
    `data-t-covered="${t('covered')}" data-t-covered-same="${t('coveredSame')}" ` +
    `data-t-allow-all="${t('allowAll')}" data-t-clean="${t('clean')}" ` +
    `data-t-action-allow="${t('actionAllow')}" data-t-action-deny="${t('actionDeny')}">` +
    `<li class="lab-note">${renderSentence(COPY.pending, locale)}</li></ul>`
  );
}

module.exports = {
  id: 'firewall',
  tabLabel: {
    ko: '방화벽\u00a0정책',
    en: 'Firewall',
    ja: 'ファイアウォール',
  },
  title: {
    ko: '방화벽\u00a0정책\u00a0시뮬레이터',
    en: 'Firewall policy simulator',
    ja: 'ファイアウォールポリシーの\u200bシミュレーター',
  },
  description: {
    ko: '패킷을\u00a0고르고\u00a0규칙\u00a0순서를\u00a0바꿔\u00a0보면서, 어느\u00a0규칙이\u00a0허용과\u00a0차단을 결정하는지\u00a0확인합니다.',
    en: 'Pick a packet and reorder the rules to see which rule decides whether it is allowed.',
    ja: 'パケットを選び、ルールを並べ替えて、どのルールが許可と拒否を\u200b決めるかを確かめます。',
  },
  /**
   * @param {LabLocale} locale
   * @returns {string}
   */
  renderBody(locale) {
    return (
      `${renderNoScriptNote(locale)}<div class="lab-fw"><div class="lab-fw__side">` +
      `${renderSamples(locale)}${renderForm(locale)}${renderResult(locale)}</div>` +
      `${renderPolicy(locale)}</div>`
    );
  },
};
