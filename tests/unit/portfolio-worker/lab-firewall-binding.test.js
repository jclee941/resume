const { createFakeElement } = require('../../helpers/fake-dom');
const { RULES, SAMPLES } = require('../../../apps/portfolio/lib/cards/lab-firewall-policy');

const MODULES = '../../../apps/portfolio/src/scripts/modules';

function node(tag, attrs, parent) {
  const element = createFakeElement(tag);
  Object.entries(attrs).forEach(([name, value]) => element.setAttribute(name, value));
  Object.defineProperty(element, 'nextElementSibling', {
    get() {
      const siblings = this.parentElement.children;
      return siblings[siblings.indexOf(this) + 1] ?? null;
    },
  });
  element.insertBefore = (child, ref) => {
    child.parentElement?.removeChild(child);
    child.parentElement = element;
    element.children.splice(element.children.indexOf(ref), 0, child);
  };
  element.replaceChildren = (...items) => {
    element.children = [];
    items.forEach((item) => element.appendChild(item));
  };
  element.focus = () => {
    global.document.activeElement = element;
  };
  parent?.appendChild(element);
  return element;
}

function buildPanel() {
  const panel = node('div', { id: 'lab-firewall' });
  const form = node('form', { 'data-lab-form': '' }, panel);
  Object.entries({ source: '', destination: '', protocol: 'tcp', port: '' }).forEach(
    ([name, v]) => {
      node(name === 'protocol' ? 'select' : 'input', { name }, form).value = v;
      node('p', { 'data-error-for': name, 'data-message': 'bad' }, form).id = `error-${name}`;
    }
  );
  SAMPLES.slice(0, 2).forEach((s, index) => {
    const button = node(
      'button',
      { class: 'lab-option', 'data-sample': s.id, 'data-value': s.id, 'aria-pressed': index === 0 },
      panel
    );
    Object.assign(button.dataset, { ...s, port: String(s.port) });
  });
  const table = node('table', { class: 'lab-table lab-fw__table' }, panel);
  const tbody = node('tbody', {}, table);
  const rows = ['block-threat', 'web-https', 'temp-any'].map((id) => {
    const r = RULES.find((item) => item.id === id);
    const row = node(
      'tr',
      {
        'data-rule': id,
        'data-source': r.source,
        'data-destination': r.destination,
        'data-protocol': r.protocol,
        'data-ports': r.ports.join(','),
        'data-action-kind': r.action,
        'data-enabled': r.enabled,
      },
      tbody
    );
    ['name', 'state'].forEach((slot) => node('span', { 'data-slot': slot }, row));
    ['up', 'down', 'toggle'].forEach((action) => node('button', { 'data-action': action }, row));
    return row;
  });
  const implicit = node('tr', { 'data-rule': 'implicit-deny', 'data-action-kind': 'deny' }, tbody);
  ['name', 'state'].forEach((slot) => node('span', { 'data-slot': slot }, implicit));
  const result = node('div', { 'data-result': '' }, panel);
  node('span', { class: 'lab-verdict' }, result);
  node('p', { class: 'lab-result__reason' }, result);
  node('ul', { 'data-findings': '' }, panel);
  node('button', { 'data-action': 'reset' }, panel);
  return { panel, form, table, tbody, result, rows };
}

describe('browser binding', () => {
  let initLabFirewall;
  beforeAll(async () => {
    ({ initLabFirewall } = await import(`${MODULES}/lab-firewall.js`));
  });
  afterEach(() => {
    delete global.document;
  });

  const install = (panel) => {
    global.document = {
      getElementById: (id) => (id === 'lab-firewall' ? panel : null),
      createElement: (tag) => node(tag, {}),
    };
  };
  const outcome = (result) =>
    `${result.getAttribute('data-verdict')}:${result.getAttribute('data-decided-by')}`;
  const press = (ui, rowId, action) => {
    const row = ui.tbody.children.find((r) => r.getAttribute('data-rule') === rowId);
    const button = row.querySelector(`[data-action="${action}"]`);
    ui.table.listeners.click[0]({ target: button });
    return button;
  };

  test('init without the panel does nothing', () => {
    global.document = { getElementById: () => null };
    expect(() => initLabFirewall()).not.toThrow();
  });

  test('binding evaluates the first sample, and selecting another updates the result', () => {
    const ui = buildPanel();
    install(ui.panel);
    initLabFirewall();
    expect(outcome(ui.result)).toBe('allow:web-https');
    expect(ui.rows[1].getAttribute('data-trace')).toBe('match');
    const threat = ui.panel.querySelector('[data-sample="threat-web"]');
    threat.click();
    expect(outcome(ui.result)).toBe('deny:block-threat');
    expect(threat.getAttribute('aria-pressed')).toBe('true');
  });

  test('moving a rule re-evaluates, keeps focus on the control and updates the ends', () => {
    const ui = buildPanel();
    install(ui.panel);
    initLabFirewall();
    ui.panel.querySelector('[data-sample="threat-web"]').click();
    const up = press(ui, 'web-https', 'up');
    expect(ui.tbody.children.map((r) => r.getAttribute('data-rule'))).toEqual([
      'web-https',
      'block-threat',
      'temp-any',
      'implicit-deny',
    ]);
    expect(outcome(ui.result)).toBe('allow:web-https');
    expect(up.disabled).toBe(true);
    expect(global.document.activeElement.getAttribute('data-action')).toBe('down');
    ui.panel.querySelector('[data-action="reset"]').click();
    expect(outcome(ui.result)).toBe('deny:block-threat');
  });

  test('invalid input marks the field and keeps the previous result', () => {
    const ui = buildPanel();
    install(ui.panel);
    initLabFirewall();
    const source = ui.form.querySelector('[name="source"]');
    source.value = '300.1.1.1';
    ui.form.listeners.submit[0]({ preventDefault() {} });
    expect(source.getAttribute('aria-invalid')).toBe('true');
    expect(source.getAttribute('aria-describedby')).toBe('error-source');
    expect(outcome(ui.result)).toBe('allow:web-https');
    expect(ui.result.getAttribute('data-stale')).toBe('true');
  });

  test('a rule change after invalid input keeps the result marked as earlier', () => {
    const ui = buildPanel();
    install(ui.panel);
    initLabFirewall();
    const source = ui.form.querySelector('[name="source"]');
    source.value = '300.1.1.1';
    ui.form.listeners.submit[0]({ preventDefault() {} });
    press(ui, 'temp-any', 'toggle');
    expect(ui.result.getAttribute('data-stale')).toBe('true');
    ui.panel.querySelector('[data-action="reset"]').click();
    expect(ui.result.getAttribute('data-stale')).toBe('true');
    source.value = '203.0.113.10';
    ui.form.listeners.submit[0]({ preventDefault() {} });
    expect(ui.result.getAttribute('data-stale')).toBeNull();
  });
});
