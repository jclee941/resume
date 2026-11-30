/**
 * Tooltip dismissal bound by ui.js: Escape marks the control whose hint shows, and the mark goes
 * when focus or the pointer leaves that control. Jest runs in node (no jsdom), so the test models
 * the DOM pieces the module touches; which control shows a hint is the browser's selector match.
 */

const DISMISSED = 'data-tooltip-dismissed';

function makeControl() {
  const attributes = new Set();
  const listeners = [];
  return {
    hasAttribute: (name) => attributes.has(name),
    setAttribute: (name) => attributes.add(name),
    removeAttribute: (name) => attributes.delete(name),
    addEventListener: (type, listener) => listeners.push({ type, listener }),
    removeEventListener: (type, listener) => {
      const index = listeners.findIndex(
        (entry) => entry.type === type && entry.listener === listener
      );
      if (index >= 0) listeners.splice(index, 1);
    },
    fire: (type) =>
      listeners.filter((entry) => entry.type === type).forEach((entry) => entry.listener()),
    listenerCount: () => listeners.length,
  };
}

function installFakeDom(showing) {
  const keydown = [];
  global.document = {
    addEventListener: (type, listener) => {
      if (type === 'keydown') keydown.push(listener);
    },
    querySelectorAll: () => showing,
  };
  return { pressKey: (key) => keydown.forEach((listener) => listener({ key })) };
}

describe('tooltip dismissal', () => {
  let initTooltipDismiss;
  beforeAll(async () => {
    ({ initTooltipDismiss } = await import('../../../apps/portfolio/src/scripts/modules/ui.js'));
  });
  afterEach(() => {
    delete global.document;
  });

  test('Escape marks the control whose hint shows, and no other key does', () => {
    const control = makeControl();
    const dom = installFakeDom([control]);
    initTooltipDismiss();

    dom.pressKey('Enter');
    expect(control.hasAttribute(DISMISSED)).toBe(false);

    dom.pressKey('Escape');
    expect(control.hasAttribute(DISMISSED)).toBe(true);
  });

  test.each(['blur', 'pointerleave'])('%s lifts the mark and leaves no listener behind', (type) => {
    const control = makeControl();
    const dom = installFakeDom([control]);
    initTooltipDismiss();
    dom.pressKey('Escape');

    control.fire(type);
    expect(control.hasAttribute(DISMISSED)).toBe(false);
    expect(control.listenerCount()).toBe(0);
  });

  test('a second Escape on a dismissed control adds no listener', () => {
    const control = makeControl();
    const dom = installFakeDom([control]);
    initTooltipDismiss();
    dom.pressKey('Escape');
    const bound = control.listenerCount();

    dom.pressKey('Escape');
    expect(control.listenerCount()).toBe(bound);
  });
});
