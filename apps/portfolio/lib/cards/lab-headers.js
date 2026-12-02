/**
 * Response header check demo (`#lab-headers`): copy and panel body. lab.js renders the tab and panel frame.
 * @module cards/lab-headers
 */

const { escapeHtml } = require('../template-sanitizer');
const { pick, renderEarlierLabel, renderNoScriptNote, renderSentence } = require('./lab-common');
const { CHECKS, UI } = require('./lab-headers-copy');

/** @typedef {import('./lab-common').LabLocale} LabLocale */

/**
 * @param {string} key
 * @param {LabLocale} locale
 * @returns {string} escaped interface text
 */
function text(key, locale) {
  return escapeHtml(pick(UI[key], locale));
}

/**
 * A row that names two headers shows each on its own line. A name breaks at its spaces first;
 * a word (a header name or a directive) breaks at a hyphen only where the cell is narrower
 * than the word.
 * @param {string} header - Comma-separated header names.
 * @returns {string}
 */
function renderHeaderNames(header) {
  const names = header
    .split(', ')
    .map((name) => {
      const words = name
        .split(' ')
        .map((word) => `<span class="lab-headers__word">${escapeHtml(word)}</span>`)
        .join(' ');
      return `<span class="lab-token lab-headers__name">${words}</span>`;
    })
    .join('');
  return `<span class="lab-headers__names">${names}</span>`;
}

/**
 * @param {LabLocale} locale
 * @returns {string}
 */
function renderRows(locale) {
  return CHECKS.map(
    (check) => `<tr class="lab-headers__row" data-check="${check.id}">
        <td data-label="${text('colHeader', locale)}">${renderHeaderNames(check.header)}</td>
        <td data-col="observed" data-label="${text('colObserved', locale)}"><span class="lab-token" data-observed></span></td>
        <td data-col="verdict" data-label="${text('colVerdict', locale)}"><span class="lab-verdict"></span></td>
        <td data-wide data-label="${text('explanation', locale)}"><span>${renderSentence(check.explanation, locale)}</span></td>
      </tr>`
  ).join('\n');
}

/**
 * Text the browser module reads at run time, so it holds no locale table.
 * @param {LabLocale} locale
 * @returns {string} attribute list for the state root
 */
function renderRuntimeText(locale) {
  const attributes = {
    'data-label-ok': 'ok',
    'data-label-weak': 'weak',
    'data-label-missing': 'missing',
    'data-msg-limited': 'limited',
    'data-msg-limited-unknown': 'limitedUnknown',
    'data-msg-failed-network': 'failedNetwork',
    'data-msg-failed-deadline': 'failedDeadline',
    'data-msg-failed-status': 'failedStatus',
  };
  return Object.entries(attributes)
    .map(([name, key]) => `${name}="${text(key, locale)}"`)
    .join(' ');
}

module.exports = {
  id: 'headers',
  tabLabel: {
    ko: '응답\u00a0헤더',
    en: 'Headers',
    ja: 'ヘッダー',
  },
  title: {
    ko: '이\u00a0사이트 응답\u00a0헤더\u00a0점검',
    en: 'Response header check for this site',
    ja: 'このサイトの\u200bレスポンスヘッダー点検',
  },
  description: {
    ko: '버튼을\u00a0누르면 이\u00a0페이지에\u00a0실제\u00a0요청을\u00a0보내, 브라우저가\u00a0받은\u00a0보안\u00a0헤더를 항목별로\u00a0보여\u00a0줍니다.',
    en: 'Press the button to send real requests for this page and list the security headers your browser received.',
    ja: 'ボタンを押すとこのページに\u200b実際のリクエストを送り、返ってきたセキュリティヘッダーを\u200b項目ごとに表示します。',
  },
  /**
   * @param {LabLocale} locale
   * @returns {string}
   */
  renderBody(locale) {
    return `${renderNoScriptNote(locale)}
<div class="lab-headers" data-lab-headers data-state="idle" aria-busy="false" ${renderRuntimeText(locale)}>
  <p class="lab-note">${renderSentence(UI.note, locale)}</p>
  <div class="lab-headers__bar">
    <button type="button" class="link-subtle lab-headers__run" data-action="run" disabled>
      <span class="lab-headers__run-idle">${text('run', locale)}</span>
      <span class="lab-headers__run-busy">${text('busy', locale)}</span>
      <span class="lab-headers__run-again">${text('again', locale)}</span>
    </button>
    <p class="lab-headers__message" data-message role="status"></p>
  </div>
  <div class="lab-headers__results" data-results>
    <p class="lab-note lab-headers__when">${renderEarlierLabel(locale, 'span')} ${text('checkedAt', locale)} <time data-checked-at></time></p>
    <table class="lab-table lab-headers__table">
      <thead>
        <tr>
          <th scope="col">${text('colHeader', locale)}</th>
          <th scope="col" data-col="observed">${text('colObserved', locale)}</th>
          <th scope="col" data-col="verdict">${text('colVerdict', locale)}</th>
          <th scope="col">${text('explanation', locale)}</th>
        </tr>
      </thead>
      <tbody>
      ${renderRows(locale)}
      </tbody>
    </table>
  </div>
  <div class="lab-headers__raw">
    <button type="button" class="link-subtle lab-headers__raw-toggle" data-action="raw" aria-expanded="false" aria-controls="lab-headers-raw" disabled>${text('raw', locale)}</button>
    <div class="lab-code lab-headers__raw-region" id="lab-headers-raw" data-open="false">
      <p class="lab-note">${text('rawTitle', locale)}</p>
      <dl class="lab-headers__raw-list" data-raw-list></dl>
    </div>
  </div>
</div>`;
  },
};
