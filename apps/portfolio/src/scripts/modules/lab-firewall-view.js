/**
 * DOM updates of the firewall demo: trace states, the result block and the policy check list.
 * Every text comes from data attributes of the server-rendered markup.
 * @module lab-firewall-view
 */

import { IMPLICIT_DENY } from './lab-firewall-engine.js';
import {
  fillLabText,
  joinLabWords,
  labElement,
  setLabSentence,
  setLabVerdict,
} from './lab-shared.js';

/** @typedef {import('./lab-firewall-engine.js').Rule} Rule */
/** @typedef {import('./lab-firewall-engine.js').Evaluation} Evaluation */
/** @typedef {import('./lab-firewall-engine.js').Finding} Finding */

/**
 * @param {Element} element
 * @param {string} name
 * @returns {string} a data attribute value that the renderer guarantees
 */
function attr(element, name) {
  return element.getAttribute(name) ?? '';
}

/**
 * @param {HTMLElement} row - A `tr[data-rule]` from the policy table.
 * @returns {Rule}
 */
export function ruleFromRow(row) {
  const ports = attr(row, 'data-ports');
  return {
    id: attr(row, 'data-rule'),
    source: attr(row, 'data-source'),
    destination: attr(row, 'data-destination'),
    protocol: /** @type {Rule['protocol']} */ (attr(row, 'data-protocol')),
    ports: ports ? ports.split(',').map(Number) : [],
    action: /** @type {Rule['action']} */ (attr(row, 'data-action-kind')),
    enabled: attr(row, 'data-enabled') === 'true',
  };
}

/**
 * @param {HTMLElement} row
 * @returns {string} the localized rule name, joined so a sentence keeps it in one phrase
 */
function ruleName(row) {
  return joinLabWords(labElement(row, '[data-slot="name"]').textContent ?? '');
}

/** @type {Record<string, string>} */
const ROW_STATES = { match: 'current', 'not-evaluated': 'skipped', disabled: 'skipped' };

/**
 * @param {HTMLElement} table
 * @param {Map<string, HTMLElement>} rows
 * @param {Evaluation} evaluation
 * @returns {void}
 */
export function applyTrace(table, rows, evaluation) {
  evaluation.trace.forEach((entry) => {
    const row = rows.get(entry.id);
    if (!row) return;
    row.setAttribute('data-trace', entry.state);
    if (entry.failed) row.setAttribute('data-failed', entry.failed);
    else row.removeAttribute('data-failed');
    const key = entry.failed ? `no-match-${entry.failed}` : entry.state;
    labElement(row, '[data-slot="state"]').textContent = attr(table, `data-t-${key}`);
    const rowState = ROW_STATES[entry.state];
    if (rowState) row.setAttribute('data-row-state', rowState);
    else row.removeAttribute('data-row-state');
  });
}

/**
 * @param {HTMLElement} result - The `[data-result]` block.
 * @param {Evaluation} evaluation
 * @param {Map<string, HTMLElement>} rows
 * @returns {void}
 */
export function applyResult(result, evaluation, rows) {
  const { verdict, decidedBy } = evaluation;
  result.setAttribute('data-verdict', verdict);
  result.setAttribute('data-decided-by', decidedBy);
  result.removeAttribute('data-stale');
  setLabVerdict(labElement(result, '.lab-verdict'), verdict, attr(result, `data-t-${verdict}`));
  const decider = rows.get(decidedBy);
  setLabSentence(
    labElement(result, '.lab-result__reason'),
    decidedBy === IMPLICIT_DENY || !decider
      ? attr(result, 'data-t-reason-implicit')
      : fillLabText(attr(result, 'data-t-reason'), { rule: ruleName(decider) })
  );
}

/**
 * @param {HTMLElement} list - The `[data-findings]` list.
 * @param {Finding[]} findings
 * @param {Map<string, HTMLElement>} rows
 * @returns {void}
 */
export function applyFindings(list, findings, rows) {
  const nameOf = (/** @type {string | undefined} */ id) => {
    const row = id ? rows.get(id) : undefined;
    return row ? ruleName(row) : '';
  };
  const items = findings.map((finding) => {
    const item = document.createElement('li');
    item.setAttribute('data-finding', finding.kind);
    item.setAttribute('data-rule', finding.rule);
    const key =
      finding.kind === 'allow-all' ? 'allow-all' : finding.sameAction ? 'covered-same' : 'covered';
    const by = finding.by ? rows.get(finding.by) : undefined;
    setLabSentence(
      item,
      fillLabText(attr(list, `data-t-${key}`), {
        rule: nameOf(finding.rule),
        by: nameOf(finding.by),
        action: by ? attr(list, `data-t-action-${attr(by, 'data-action-kind')}`) : '',
      })
    );
    return item;
  });
  if (items.length === 0) {
    const empty = document.createElement('li');
    empty.setAttribute('data-findings-empty', '');
    setLabSentence(empty, attr(list, 'data-t-clean'));
    items.push(empty);
  }
  list.replaceChildren(...items);
}
