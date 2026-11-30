/**
 * Binds the `#lab-firewall` demo panel rendered by lib/cards/lab-firewall.js.
 * @module lab-firewall
 */

import { checkPolicy, evaluate, moveRule, parsePacket } from './lab-firewall-engine.js';
import {
  clearErrors,
  field,
  fillSample,
  readPacket,
  showErrors,
  syncPort,
} from './lab-firewall-form.js';
import { applyFindings, applyResult, applyTrace, ruleFromRow } from './lab-firewall-view.js';
import { bindLabOptions, enableLabControls, labElement, labElements } from './lab-shared.js';

/** @typedef {import('./lab-firewall-engine.js').Packet} Packet */

/**
 * @returns {void}
 */
export function initLabFirewall() {
  const panel = document.getElementById('lab-firewall');
  if (!panel) return;
  const form = labElement(panel, 'form[data-lab-form]');
  const table = labElement(panel, 'table.lab-fw__table');
  const result = labElement(panel, '[data-result]');
  const findings = labElement(panel, '[data-findings]');
  const tbody = labElement(table, 'tbody');
  const rowList = labElements(tbody, 'tr[data-rule]');
  const rows = new Map(rowList.map((row) => [row.getAttribute('data-rule') ?? '', row]));
  const movable = rowList.filter((row) => row.querySelector('[data-action="up"]'));
  const defaultOrder = movable.map((row) => row.getAttribute('data-rule') ?? '');
  const defaultEnabled = movable.map((row) => row.getAttribute('data-enabled') ?? 'false');
  let order = defaultOrder;
  /** @type {Packet | null} */
  let packet = null;
  /** The form holds input that failed to parse, so the result shown is for the earlier packet. */
  let invalid = false;

  const rules = () => order.map((id) => ruleFromRow(/** @type {HTMLElement} */ (rows.get(id))));

  const syncRows = () => {
    let next = labElement(tbody, '[data-rule="implicit-deny"]');
    for (let index = order.length - 1; index >= 0; index -= 1) {
      const row = /** @type {HTMLElement} */ (rows.get(order[index]));
      if (row.nextElementSibling !== next) tbody.insertBefore(row, next);
      next = row;
      /** @type {HTMLButtonElement} */ (labElement(row, '[data-action="up"]')).disabled =
        index === 0;
      /** @type {HTMLButtonElement} */ (labElement(row, '[data-action="down"]')).disabled =
        index === order.length - 1;
      labElement(row, '[data-action="toggle"]').setAttribute(
        'aria-checked',
        row.getAttribute('data-enabled') ?? 'false'
      );
    }
  };

  const refresh = () => {
    applyFindings(findings, checkPolicy(rules()), rows);
    if (!packet) return;
    const evaluation = evaluate(rules(), packet);
    applyTrace(table, rows, evaluation);
    applyResult(result, evaluation, rows);
    // A rule change re-evaluates the earlier packet: keep it marked while the form is invalid.
    if (invalid) result.setAttribute('data-stale', 'true');
  };

  const selectSample = bindLabOptions(panel, (id) => {
    const button = labElement(panel, `button[data-sample="${id}"]`);
    fillSample(form, button.dataset);
    submit();
  });

  const submit = () => {
    const parsed = parsePacket(readPacket(form));
    invalid = !parsed.ok;
    if (!parsed.ok) {
      result.setAttribute('data-stale', 'true');
      showErrors(form, parsed.errors);
      return;
    }
    clearErrors(form);
    packet = parsed.packet;
    refresh();
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submit();
  });
  form.addEventListener('input', () => selectSample(''));
  field(form, 'protocol').addEventListener('change', () => syncPort(form));

  table.addEventListener('click', (event) => {
    const control = /** @type {Element} */ (event.target).closest('button[data-action]');
    const row = /** @type {HTMLElement | null} */ (control?.closest('tr[data-rule]') ?? null);
    if (!control || !row) return;
    const id = row.getAttribute('data-rule') ?? '';
    const action = control.getAttribute('data-action');
    if (action === 'toggle') {
      row.setAttribute('data-enabled', String(row.getAttribute('data-enabled') !== 'true'));
    } else {
      order = moveRule(order, id, action === 'up' ? -1 : 1);
    }
    syncRows();
    refresh();
    if (action === 'up' || action === 'down') {
      const same = /** @type {HTMLButtonElement} */ (control);
      const other = labElement(row, `[data-action="${action === 'up' ? 'down' : 'up'}"]`);
      (same.disabled ? other : same).focus();
    }
  });

  labElement(panel, '[data-action="reset"]').addEventListener('click', () => {
    order = defaultOrder;
    movable.forEach((row, index) => row.setAttribute('data-enabled', defaultEnabled[index]));
    syncRows();
    refresh();
  });

  enableLabControls(panel);
  syncRows();
  syncPort(form);
  const first = labElement(panel, 'button[data-sample][aria-pressed="true"]');
  fillSample(form, first.dataset);
  submit();
}
