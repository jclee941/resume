class CopyButton extends EventTarget {
  hidden = true;
  classList = {
    add: (name) => this.classes.add(name),
    remove: (name) => this.classes.delete(name),
  };
  classes = new Set();
}
class ManualAddress {
  value = 'test@example.com';
  hidden = true;
  focus = jest.fn();
  select = jest.fn();
  getAttribute = () => 'Copy this email address.';
}

function mount(init, clipboard) {
  global.navigator = { clipboard };
  const button = new CopyButton();
  const status = { textContent: '' };
  const field = new ManualAddress();
  const children = {
    'button[data-contact-email]': button,
    '.contact-copy-status': status,
    '.contact-copy-manual': field,
  };
  const group = { querySelector: (selector) => children[selector] };
  init({ querySelectorAll: () => [group] });
  return { button, status, field };
}

describe('contact address copy', () => {
  let initContactCopy;
  beforeAll(async () => {
    ({ initContactCopy } =
      await import('../../../apps/portfolio/src/scripts/modules/contact-copy.js'));
  });
  beforeEach(() => {
    jest.useFakeTimers();
    global.window = { setTimeout, clearTimeout };
    global.document = { documentElement: { lang: 'en' } };
    global.HTMLInputElement = ManualAddress;
    global.HTMLButtonElement = CopyButton;
  });
  afterEach(() => {
    jest.useRealTimers();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.HTMLInputElement;
    delete global.HTMLButtonElement;
  });

  test('the copy button writes the address and briefly announces success', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    const { button, status, field } = mount(initContactCopy, { writeText });
    expect(button.hidden).toBe(false);
    button.dispatchEvent(new Event('click'));
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledWith(field.value);
    expect(status.textContent).toBe('Address copied.');
    expect(field.hidden).toBe(true);
    jest.runAllTimers();
    expect(status.textContent).toBe('');
  });
  test.each([undefined, { writeText: () => Promise.reject(new Error('denied')) }])(
    'provides a selected, focusable address when the clipboard cannot write',
    async (clipboard) => {
      const { button, status, field } = mount(initContactCopy, clipboard);
      button.dispatchEvent(new Event('click'));
      await Promise.resolve();
      expect(field.hidden).toBe(false);
      expect(field.focus).toHaveBeenCalled();
      expect(field.select).toHaveBeenCalled();
      expect(status.textContent).toBe('Copy this email address.');
    }
  );
});
