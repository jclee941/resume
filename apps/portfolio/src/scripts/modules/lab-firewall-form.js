/**
 * The packet form of the firewall demo: reading values, filling a sample and showing the cause
 * of invalid input beside its field.
 * @module lab-firewall-form
 */

import { labElement, setLabSentence } from './lab-shared.js';

/** @typedef {import('./lab-firewall-engine.js').RawPacket} RawPacket */
/** @typedef {import('./lab-firewall-engine.js').PacketField} PacketField */

/** @type {PacketField[]} */
const PACKET_FIELDS = ['source', 'destination', 'port'];

/**
 * @param {ParentNode} form
 * @param {string} name
 * @returns {HTMLInputElement | HTMLSelectElement}
 */
export function field(form, name) {
  return /** @type {HTMLInputElement | HTMLSelectElement} */ (labElement(form, `[name="${name}"]`));
}

/**
 * @param {ParentNode} form
 * @returns {RawPacket}
 */
export function readPacket(form) {
  return {
    source: field(form, 'source').value,
    destination: field(form, 'destination').value,
    protocol: /** @type {RawPacket['protocol']} */ (field(form, 'protocol').value),
    port: field(form, 'port').value,
  };
}

/**
 * @param {ParentNode} form
 * @param {PacketField} name
 * @returns {void}
 */
function clearError(form, name) {
  const input = field(form, name);
  input.removeAttribute('aria-invalid');
  input.removeAttribute('aria-describedby');
  labElement(form, `[data-error-for="${name}"]`).textContent = '';
}

/**
 * @param {ParentNode} form
 * @returns {void}
 */
export function clearErrors(form) {
  PACKET_FIELDS.forEach((name) => clearError(form, name));
}

/**
 * Marks each invalid field, connects its message and moves focus to the first one.
 * @param {ParentNode} form
 * @param {PacketField[]} errors
 * @returns {void}
 */
export function showErrors(form, errors) {
  PACKET_FIELDS.forEach((name) => {
    if (!errors.includes(name)) {
      clearError(form, name);
      return;
    }
    const message = labElement(form, `[data-error-for="${name}"]`);
    setLabSentence(message, message.getAttribute('data-message') ?? '');
    const input = field(form, name);
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', message.id);
  });
  field(form, errors[0]).focus();
}

/**
 * An icmp packet has no port, so the port field is emptied and disabled.
 * @param {ParentNode} form
 * @returns {void}
 */
export function syncPort(form) {
  const port = /** @type {HTMLInputElement} */ (field(form, 'port'));
  const icmp = field(form, 'protocol').value === 'icmp';
  port.disabled = icmp;
  if (icmp) {
    port.value = '';
    clearError(form, 'port');
  }
}

/**
 * @param {ParentNode} form
 * @param {DOMStringMap} sample - The dataset of a `button[data-sample]`.
 * @returns {void}
 */
export function fillSample(form, sample) {
  field(form, 'source').value = sample.source ?? '';
  field(form, 'destination').value = sample.destination ?? '';
  field(form, 'protocol').value = sample.protocol ?? 'tcp';
  field(form, 'port').value = sample.port ?? '';
  clearErrors(form);
  syncPort(form);
}
