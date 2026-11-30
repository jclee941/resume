/**
 * Firewall policy evaluation: first enabled matching rule decides, an implicit deny closes the
 * list. Pure logic, no DOM and no globals; addresses are unsigned 32-bit integers.
 * @module lab-firewall-engine
 */

/**
 * @typedef {'tcp' | 'udp' | 'icmp'} Protocol
 * @typedef {'allow' | 'deny'} Action
 * @typedef {{ first: number, last: number }} Range
 * @typedef {Object} Rule
 * @property {string} id
 * @property {string} source - `any` or an IPv4 CIDR.
 * @property {string} destination - `any` or an IPv4 CIDR.
 * @property {'any' | Protocol} protocol
 * @property {number[]} ports - Empty means every port of the protocol.
 * @property {Action} action
 * @property {boolean} enabled
 * @typedef {Object} Packet
 * @property {number} source
 * @property {number} destination
 * @property {Protocol} protocol
 * @property {number | null} port - `null` for icmp.
 * @typedef {'source' | 'destination' | 'service'} Field
 * @typedef {Object} TraceEntry
 * @property {string} id
 * @property {'disabled' | 'no-match' | 'match' | 'not-evaluated'} state
 * @property {Field} [failed] - The first field that did not match, for `no-match`.
 * @typedef {Object} Evaluation
 * @property {Action} verdict
 * @property {string} decidedBy - The rule id, or `implicit-deny`.
 * @property {TraceEntry[]} trace
 * @typedef {Object} Finding
 * @property {'covered' | 'allow-all'} kind
 * @property {string} rule
 * @property {string} [by] - The covering rule, for `covered`.
 * @property {boolean} [sameAction] - Whether the covering rule has the same action.
 * @typedef {Object} RawPacket
 * @property {string} source
 * @property {string} destination
 * @property {Protocol} protocol
 * @property {string} port
 * @typedef {'source' | 'destination' | 'port'} PacketField
 * @typedef {{ ok: true, packet: Packet } | { ok: false, errors: PacketField[] }} PacketParse
 */

export const IMPLICIT_DENY = 'implicit-deny';
const ADDRESS_SPACE = 2 ** 32;
const OCTET = /^(0|[1-9]\d{0,2})$/;

/**
 * @param {string} text
 * @returns {number | null} the address as an unsigned 32-bit integer
 */
export function parseIPv4(text) {
  const parts = text.trim().split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!OCTET.test(part) || Number(part) > 255) return null;
    value = value * 256 + Number(part);
  }
  return value;
}

/**
 * @param {string} text - `any`, an IPv4 CIDR, or a bare address (a /32).
 * @returns {Range | null}
 */
export function parseRange(text) {
  const value = text.trim();
  if (value === 'any') return { first: 0, last: ADDRESS_SPACE - 1 };
  const [address, prefixText, ...rest] = value.split('/');
  const base = parseIPv4(address);
  if (base === null || rest.length > 0) return null;
  if (prefixText !== undefined && !/^\d{1,2}$/.test(prefixText)) return null;
  const prefix = prefixText === undefined ? 32 : Number(prefixText);
  if (prefix > 32) return null;
  const size = 2 ** (32 - prefix);
  const first = Math.floor(base / size) * size;
  return { first, last: first + size - 1 };
}

/**
 * @param {string} text
 * @returns {number | null} a port from 1 to 65535
 */
export function parsePort(text) {
  const value = text.trim();
  if (!/^\d{1,5}$/.test(value)) return null;
  const port = Number(value);
  return port >= 1 && port <= 65535 ? port : null;
}

/**
 * @param {RawPacket} raw
 * @returns {PacketParse}
 */
export function parsePacket(raw) {
  const source = parseIPv4(raw.source);
  const destination = parseIPv4(raw.destination);
  const port = raw.protocol === 'icmp' ? null : parsePort(raw.port);
  /** @type {PacketField[]} */
  const errors = [];
  if (source === null) errors.push('source');
  if (destination === null) errors.push('destination');
  if (raw.protocol !== 'icmp' && port === null) errors.push('port');
  if (errors.length > 0 || source === null || destination === null) return { ok: false, errors };
  return { ok: true, packet: { source, destination, protocol: raw.protocol, port } };
}

/**
 * @typedef {Object} Compiled
 * @property {Rule} rule
 * @property {Range} source
 * @property {Range} destination
 */

/**
 * @param {Rule} rule - A rule from trusted markup; an unparsable address is a programming error.
 * @returns {Compiled}
 */
function compile(rule) {
  const source = parseRange(rule.source);
  const destination = parseRange(rule.destination);
  if (!source || !destination) throw new TypeError(`Invalid address in rule ${rule.id}`);
  return { rule, source, destination };
}

/**
 * @param {Range} outer
 * @param {Range} inner
 * @returns {boolean}
 */
function contains(outer, inner) {
  return outer.first <= inner.first && inner.last <= outer.last;
}

/**
 * @param {Rule} rule
 * @param {Packet} packet
 * @returns {boolean}
 */
function serviceMatches(rule, packet) {
  if (rule.protocol === 'any') return true;
  if (rule.protocol !== packet.protocol) return false;
  if (rule.ports.length === 0) return true;
  return packet.port !== null && rule.ports.includes(packet.port);
}

/**
 * @param {Compiled} compiled
 * @param {Packet} packet
 * @returns {Field | null} the first field that failed, or `null` when the rule matches
 */
function failedField(compiled, packet) {
  const point = (/** @type {number} */ value) => ({ first: value, last: value });
  if (!contains(compiled.source, point(packet.source))) return 'source';
  if (!contains(compiled.destination, point(packet.destination))) return 'destination';
  return serviceMatches(compiled.rule, packet) ? null : 'service';
}

/**
 * @param {Rule[]} rules - In evaluation order.
 * @param {Packet} packet
 * @returns {Evaluation}
 */
export function evaluate(rules, packet) {
  /** @type {TraceEntry[]} */
  const trace = [];
  /** @type {Rule | null} */
  let decider = null;
  for (const rule of rules) {
    if (!rule.enabled) {
      trace.push({ id: rule.id, state: 'disabled' });
    } else if (decider) {
      trace.push({ id: rule.id, state: 'not-evaluated' });
    } else {
      const failed = failedField(compile(rule), packet);
      if (failed) {
        trace.push({ id: rule.id, state: 'no-match', failed });
      } else {
        trace.push({ id: rule.id, state: 'match' });
        decider = rule;
      }
    }
  }
  trace.push({ id: IMPLICIT_DENY, state: decider ? 'not-evaluated' : 'match' });
  return decider
    ? { verdict: decider.action, decidedBy: decider.id, trace }
    : { verdict: 'deny', decidedBy: IMPLICIT_DENY, trace };
}

/**
 * @param {Rule} outer
 * @param {Rule} inner
 * @returns {boolean} whether every service of inner is also a service of outer
 */
function serviceContains(outer, inner) {
  if (outer.protocol === 'any') return true;
  if (inner.protocol !== outer.protocol) return false;
  if (outer.ports.length === 0) return true;
  return inner.ports.length > 0 && inner.ports.every((port) => outer.ports.includes(port));
}

/**
 * @param {Compiled} outer
 * @param {Compiled} inner
 * @returns {boolean}
 */
function covers(outer, inner) {
  return (
    contains(outer.source, inner.source) &&
    contains(outer.destination, inner.destination) &&
    serviceContains(outer.rule, inner.rule)
  );
}

/**
 * The policy check: enabled rules that one earlier enabled rule fully covers, and enabled allow
 * rules that cover every source, destination and service.
 * @param {Rule[]} rules - In evaluation order.
 * @returns {Finding[]}
 */
export function checkPolicy(rules) {
  const enabled = rules.filter((rule) => rule.enabled).map(compile);
  /** @type {Finding[]} */
  const findings = [];
  enabled.forEach((inner, index) => {
    const outer = enabled.slice(0, index).find((earlier) => covers(earlier, inner));
    if (outer) {
      findings.push({
        kind: 'covered',
        rule: inner.rule.id,
        by: outer.rule.id,
        sameAction: outer.rule.action === inner.rule.action,
      });
    }
    const { rule, source, destination } = inner;
    const everything = { first: 0, last: ADDRESS_SPACE - 1 };
    if (
      rule.action === 'allow' &&
      rule.protocol === 'any' &&
      contains(source, everything) &&
      contains(destination, everything)
    ) {
      findings.push({ kind: 'allow-all', rule: rule.id });
    }
  });
  return findings;
}

/**
 * @param {string[]} order - Rule ids in evaluation order.
 * @param {string} id
 * @param {-1 | 1} step
 * @returns {string[]} a new order; unchanged when the rule is already at that end
 */
export function moveRule(order, id, step) {
  const from = order.indexOf(id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= order.length) return order;
  const next = order.slice();
  next[from] = order[to];
  next[to] = id;
  return next;
}
