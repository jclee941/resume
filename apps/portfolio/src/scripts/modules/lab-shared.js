/**
 * Helpers the lab demo modules share. Every text they place comes from server-rendered markup
 * (data attributes), so the modules hold no locale tables.
 * @module lab-shared
 */

/** @typedef {'allow' | 'deny' | 'warn' | 'neutral'} LabVerdictKind */

/**
 * The renderer guarantees the element, so a missing one is a markup defect: the throw withholds
 * `data-js-ready` and the early-script fail-safe shows every panel without scripts.
 * @param {ParentNode} root
 * @param {string} selector
 * @returns {HTMLElement}
 */
export function labElement(root, selector) {
  const element = root.querySelector(selector);
  if (!element) throw new Error(`Missing ${selector} in a lab panel`);
  return /** @type {HTMLElement} */ (element);
}

/**
 * @param {ParentNode} root
 * @param {string} selector
 * @returns {HTMLElement[]}
 */
export function labElements(root, selector) {
  return /** @type {HTMLElement[]} */ (Array.from(root.querySelectorAll(selector)));
}

/**
 * Replaces every `{key}` placeholder of a server-rendered sentence template.
 * @param {string} template
 * @param {Record<string, string | number>} values
 * @returns {string}
 */
export function fillLabText(template, values) {
  return Object.entries(values).reduce(
    (text, [key, value]) => text.split(`{${key}}`).join(String(value)),
    template
  );
}

const JAPANESE = /[\u3040-\u30ff\u4e00-\u9fff]/;

/**
 * Joins the words of a name, so a sentence that quotes it keeps the name in one phrase.
 * @param {string} name
 * @returns {string}
 */
export function joinLabWords(name) {
  return name.replaceAll(' ', '\u00a0');
}

/**
 * Places a sentence so it breaks only between its phrases, the way the server renderer does
 * (renderSentence in lab-common.js): U+00A0 joins the words of a phrase, and a Japanese sentence
 * ends one at 、 and 。 and wherever its template puts U+200B; U+2028 starts a new line. A phrase
 * is an inline block.
 * @param {Element} element
 * @param {string} text
 * @returns {void}
 */
export function setLabSentence(element, text) {
  const parts = text
    .replace(/([、。])(?=[^\s\u200b])/g, '$1\u200b')
    .split(/( |\u200b|\u2028)/)
    .filter((part) => part !== '' && part !== '\u200b')
    .map((part) => {
      if (part === '\u2028') return document.createElement('br');
      if (!part.includes('\u00a0') && !JAPANESE.test(part)) return part;
      const phrase = document.createElement('span');
      phrase.className = 'lab-phrase';
      phrase.textContent = part.replaceAll('\u00a0', ' ');
      return phrase;
    });
  element.textContent = '';
  element.append(...parts);
}

/**
 * Enables the server-rendered disabled controls of a panel once its module has bound them.
 * @param {ParentNode} panel
 * @returns {void}
 */
export function enableLabControls(panel) {
  panel.querySelectorAll('button, input, select, textarea').forEach((control) => {
    control.removeAttribute('disabled');
  });
}

/**
 * Binds a single-select group of `button.lab-option[data-value]`; the pressed option carries
 * `aria-pressed="true"`.
 * @param {ParentNode} group
 * @param {(value: string) => void} onChange - Called when a press changes the value.
 * @returns {(value: string) => void} selects an option by value without calling onChange
 */
export function bindLabOptions(group, onChange) {
  const options = labElements(group, 'button.lab-option[data-value]');
  /** @param {string} value */
  const select = (value) => {
    options.forEach((option) => {
      option.setAttribute('aria-pressed', String(option.getAttribute('data-value') === value));
    });
  };
  options.forEach((option) => {
    option.addEventListener('click', () => {
      const value = option.getAttribute('data-value') || '';
      if (option.getAttribute('aria-pressed') === 'true') return;
      select(value);
      onChange(value);
    });
  });
  return select;
}

/**
 * Sets a `.lab-verdict` element's kind (lab.css draws the glyph) and its visible label.
 * @param {Element} element
 * @param {LabVerdictKind} kind
 * @param {string} label - Text read from the server-rendered DOM.
 * @returns {void}
 */
export function setLabVerdict(element, kind, label) {
  element.setAttribute('data-verdict', kind);
  element.textContent = label;
}
