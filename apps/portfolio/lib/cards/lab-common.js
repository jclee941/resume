/**
 * Shared pieces of the lab renderers: the demo contract, locale selection and the no-script note.
 * Kept apart from lab.js so demo modules can use them without a circular require.
 * @module cards/lab-common
 */

const { escapeHtml } = require('../template-sanitizer');
const { keepKatakanaRuns } = require('./atomic-phrases');
const { keepHyphenatedTokens } = require('./text-breaks');

/**
 * Lab copy marks its phrases, and a line breaks only between them. U+00A0 joins the words of one
 * phrase: a noun with its modifiers, a verb with its auxiliary, a short clause that fits a phone
 * line. A Japanese sentence, which has no spaces, ends a phrase at 、 and 。 and wherever the copy
 * puts U+200B. U+2028 starts a new line (a policy-check finding puts its two sentences on two).
 * @typedef {'ko' | 'en' | 'ja'} LabLocale
 * @typedef {{ ko: string, en: string, ja: string }} LabCopy
 * @typedef {Object} LabDemo
 * @property {string} id - Suffix of the panel id (`lab-<id>`) and the tab id (`lab-tab-<id>`).
 * @property {LabCopy} tabLabel - One noun shown on the tab.
 * @property {LabCopy} title - Panel heading.
 * @property {LabCopy} description - One sentence saying what to try.
 * @property {(locale: LabLocale, projects: import('./projects').Project[]) => string} renderBody - HTML placed inside `div.lab-panel__body`.
 */

const PHRASE_JOIN = '\u00a0';
const PHRASE_SEAM = '\u200b';
const LINE_BREAK = '\u2028';
const JAPANESE = /[\u3040-\u30ff\u4e00-\u9fff]/;

/** @type {LabCopy} */
const NO_SCRIPT_NOTE = {
  ko: '이\u00a0데모는 자바스크립트가\u00a0켜져\u00a0있어야\u00a0동작합니다.',
  en: 'This demo needs JavaScript.',
  ja: 'このデモの操作には JavaScript\u00a0が必要です。',
};

/** @type {LabCopy} */
const EARLIER = { ko: '이전\u00a0결과', en: 'Earlier result', ja: '前回の結果' };

/**
 * @param {LabCopy} copy
 * @param {LabLocale} locale
 * @returns {string} the copy for the locale, unescaped
 */
function pick(copy, locale) {
  return copy[locale];
}

/**
 * The note each panel shows while scripts are off; lab.css hides it under html.js.
 * @param {LabLocale} locale
 * @returns {string}
 */
function renderNoScriptNote(locale) {
  return `<p class="lab-note lab-noscript">${renderSentence(NO_SCRIPT_NOTE, locale)}</p>`;
}

/**
 * The label a result shows while it is stale; lab.css shows it only inside `[data-stale='true']`.
 * @param {LabLocale} locale
 * @param {string} tag - `span` inside a line of text, `p` as a line of its own.
 * @returns {string}
 */
function renderEarlierLabel(locale, tag) {
  return `<${tag} class="lab-earlier">${escapeHtml(pick(EARLIER, locale))}</${tag}>`;
}

/**
 * @param {string} text
 * @returns {string[]} the phrases of a sentence, the single spaces between them and its line
 *   breaks, in order
 */
function splitPhrases(text) {
  return text
    .replace(/([、。])(?=[^\s\u200b])/g, `$1${PHRASE_SEAM}`)
    .split(/( |\u200b|\u2028)/)
    .filter((part) => part !== '' && part !== PHRASE_SEAM);
}

/**
 * A sentence that breaks only between its phrases. A phrase is an inline block (lab.css), so it
 * moves to the next line whole and wraps inside only where its column is narrower than the
 * phrase. Short hyphenated tokens and, in Japanese, katakana words never break. The browser
 * modules place their sentences the same way (setLabSentence in lab-shared.js).
 * @param {LabCopy} copy
 * @param {LabLocale} locale
 * @returns {string} HTML
 */
function renderSentence(copy, locale) {
  return splitPhrases(pick(copy, locale))
    .map((part) => {
      if (part === ' ') return part;
      if (part === LINE_BREAK) return '<br>';
      const words = escapeHtml(part.replaceAll(PHRASE_JOIN, ' '));
      const kept = keepHyphenatedTokens(words, 'atomic-phrase');
      const html = locale === 'ja' ? keepKatakanaRuns(kept) : kept;
      const isPhrase = part.includes(PHRASE_JOIN) || JAPANESE.test(part);
      return isPhrase ? `<span class="lab-phrase">${html}</span>` : html;
    })
    .join('');
}

module.exports = { pick, renderEarlierLabel, renderNoScriptNote, renderSentence };
