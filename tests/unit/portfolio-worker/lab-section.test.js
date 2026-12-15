const fs = require('fs');
const path = require('path');
const { generateLabDemos } = require('../../../apps/portfolio/lib/cards/lab');
const { buildJapaneseTemplate } = require('../../../apps/portfolio/lib/japanese-template');
const { createFakeElement } = require('../../helpers/fake-dom');

const PORTFOLIO = path.resolve(__dirname, '../../../apps/portfolio');
const MODULES = '../../../apps/portfolio/src/scripts/modules';
const IDS = ['firewall', 'detection', 'headers', 'vpn', 'audit'];
const read = (...parts) => fs.readFileSync(path.join(PORTFOLIO, ...parts), 'utf8');

const openingTags = (html, tag, className) =>
  [...html.matchAll(new RegExp(`<${tag}\\b[^>]*class="${className}"[^>]*>`, 'g'))].map(
    (match) => match[0]
  );
const attr = (tag, name) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1] ?? null;

describe.each(['ko', 'en', 'ja'])('generateLabDemos(%s)', (locale) => {
  const html = generateLabDemos(locale);

  test('renders one tab and one panel per demo with matching ids and ARIA wiring', () => {
    const tabs = openingTags(html, 'button', 'lab-tab');
    const panels = openingTags(html, 'div', 'lab-panel');
    expect(tabs.map((tag) => attr(tag, 'id'))).toEqual(IDS.map((id) => `lab-tab-${id}`));
    expect(panels.map((tag) => attr(tag, 'id'))).toEqual(IDS.map((id) => `lab-${id}`));
    tabs.forEach((tag, index) => {
      expect(attr(tag, 'role')).toBe('tab');
      expect(attr(tag, 'aria-controls')).toBe(`lab-${IDS[index]}`);
      expect(attr(tag, 'aria-selected')).toBe(String(index === 0));
      expect(attr(tag, 'tabindex')).toBe(index === 0 ? '0' : '-1');
      expect(tag).toMatch(/\sdisabled[\s>]/);
    });
    panels.forEach((tag, index) => {
      expect(attr(tag, 'role')).toBe('tabpanel');
      expect(attr(tag, 'aria-labelledby')).toBe(`lab-tab-${IDS[index]}`);
      expect(attr(tag, 'data-selected')).toBe(String(index === 0));
    });
    expect(html).toMatch(/<div class="lab-tabs" role="tablist" aria-label="[^"]+">/);
    expect(html).not.toMatch(/<section\b/);
    expect(html.match(/class="lab-note lab-noscript"/g)).toHaveLength(3);
  });

  test('carries no inline style attribute', () => {
    expect(html).not.toMatch(/\sstyle=/);
  });
});

test('EN markup holds no Hangul, Kana or Han and JA markup holds no Hangul', () => {
  expect(generateLabDemos('en')).not.toMatch(/[\p{Script=Hangul}\p{Script=Han}\u3040-\u30ff]/u);
  expect(generateLabDemos('ja')).not.toMatch(/\p{Script=Hangul}/u);
});

describe.each(['index.html', 'index-en.html'])('lab placement in %s', (file) => {
  const html = read(file);

  test('the placeholder sits inside #lab between #projects and #skills', () => {
    const projects = html.indexOf('id="projects"');
    const lab = html.indexOf('<section id="lab"');
    const placeholder = html.indexOf('<!-- LAB_DEMOS_PLACEHOLDER -->');
    const skills = html.indexOf('id="skills"');
    expect(projects).toBeGreaterThan(-1);
    expect([projects < lab, lab < placeholder, placeholder < skills]).toEqual([true, true, true]);
    expect(html.slice(lab, placeholder)).not.toContain('</section>');
  });

  test('the header links to #lab directly after the projects link', () => {
    const nav = html.slice(
      html.indexOf('id="nav-links"'),
      html.indexOf('</div>', html.indexOf('id="nav-links"'))
    );
    const hrefs = [...nav.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
    expect(hrefs).toEqual(['#resume', '#projects', '#lab', '#skills', '#about', '#contact']);
  });
});

test('the Japanese build leaves no Hangul inside a nav link', () => {
  const html = buildJapaneseTemplate(read('index.html'));
  const labels = [...html.matchAll(/<a [^>]*class="nav-link"[^>]*>([^<]*)<\/a>/g)].map(
    (match) => match[1]
  );
  expect(labels).toHaveLength(6);
  labels.forEach((label) => expect(label).not.toMatch(/\p{Script=Hangul}/u));
});

describe('lab tabs binding', () => {
  let hashListeners;

  function mount(hash = '') {
    const lab = createFakeElement('div');
    const tablist = createFakeElement('div');
    tablist.className = 'lab-tabs';
    lab.appendChild(tablist);
    const ids = {};
    const tabs = IDS.map((id, index) => {
      const tab = createFakeElement('button');
      tab.className = 'lab-tab';
      tab.setAttribute('aria-controls', `lab-${id}`);
      tab.setAttribute('aria-selected', String(index === 0));
      tab.setAttribute('tabindex', index === 0 ? '0' : '-1');
      tab.setAttribute('disabled', '');
      tab.focus = jest.fn();
      tablist.appendChild(tab);
      const panel = createFakeElement('div');
      panel.className = 'lab-panel';
      panel.setAttribute('data-selected', String(index === 0));
      panel.scrollIntoView = jest.fn();
      lab.appendChild(panel);
      ids[`lab-${id}`] = panel;
      return { tab, panel };
    });
    hashListeners = [];
    global.document = {
      querySelector: (selector) => lab.querySelector(selector),
      getElementById: (id) => ids[id] ?? null,
    };
    global.window = {
      location: { hash },
      history: {
        replaceState: jest.fn((_state, _title, next) => {
          global.window.location.hash = next;
        }),
        pushState: jest.fn((_state, _title, next) => {
          global.window.location.hash = next;
        }),
      },
      addEventListener: (type, handler) => type === 'hashchange' && hashListeners.push(handler),
    };
    return tabs;
  }

  const selected = (tabs) => tabs.map(({ tab }) => tab.getAttribute('aria-selected'));
  const tabStops = (tabs) => tabs.map(({ tab }) => tab.getAttribute('tabindex'));
  const panels = (tabs) => tabs.map(({ panel }) => panel.getAttribute('data-selected'));
  const press = (tab, key) => {
    const event = { key, preventDefault: jest.fn() };
    tab.listeners.keydown.forEach((handler) => handler(event));
    return event;
  };

  afterEach(() => {
    delete global.document;
    delete global.window;
  });

  test('enables the tabs and selects on click with one tab stop', async () => {
    const tabs = mount();
    const { initLabTabs } = await import(`${MODULES}/lab-tabs.js`);
    initLabTabs();
    expect(tabs.every(({ tab }) => !tab.hasAttribute('disabled'))).toBe(true);

    tabs[2].tab.click();
    expect(selected(tabs)).toEqual(['false', 'false', 'true', 'false', 'false']);
    expect(tabStops(tabs)).toEqual(['-1', '-1', '0', '-1', '-1']);
    expect(panels(tabs)).toEqual(['false', 'false', 'true', 'false', 'false']);
    expect(tabs[2].tab.getAttribute('data-selected')).toBe('true');
    expect(global.window.history.pushState).not.toHaveBeenCalled();
    expect(global.window.location.hash).toBe('#lab-headers');
  });

  test('keeps an incoming panel in history once and shares the latest selection', async () => {
    const tabs = mount('#lab-detection');
    const { initLabTabs } = await import(`${MODULES}/lab-tabs.js`);
    initLabTabs();
    press(tabs[1].tab, 'ArrowRight');
    press(tabs[2].tab, 'ArrowRight');
    expect(global.window.history.pushState).toHaveBeenCalledTimes(1);
    expect(global.window.history.replaceState).toHaveBeenCalledTimes(1);
    expect(global.window.location.hash).toBe('#lab-vpn');
  });

  test('arrow keys wrap and Home/End jump, moving selection and focus together', async () => {
    const tabs = mount();
    const { initLabTabs } = await import(`${MODULES}/lab-tabs.js`);
    initLabTabs();

    expect(press(tabs[0].tab, 'ArrowLeft').preventDefault).toHaveBeenCalled();
    expect(selected(tabs)).toEqual(['false', 'false', 'false', 'false', 'true']);
    expect(tabs[4].tab.focus).toHaveBeenCalled();
    press(tabs[4].tab, 'ArrowRight');
    expect(selected(tabs)).toEqual(['true', 'false', 'false', 'false', 'false']);
    press(tabs[0].tab, 'End');
    expect(panels(tabs)).toEqual(['false', 'false', 'false', 'false', 'true']);
    press(tabs[4].tab, 'Home');
    expect(tabStops(tabs)).toEqual(['0', '-1', '-1', '-1', '-1']);
    expect(press(tabs[0].tab, 'Enter').preventDefault).not.toHaveBeenCalled();
    expect(selected(tabs)).toEqual(['true', 'false', 'false', 'false', 'false']);
  });

  test('a panel id in the hash selects its tab at init and on hashchange', async () => {
    const tabs = mount('#lab-detection');
    const { initLabTabs } = await import(`${MODULES}/lab-tabs.js`);
    initLabTabs();
    expect(selected(tabs)).toEqual(['false', 'true', 'false', 'false', 'false']);

    global.window.location.hash = '#lab-headers';
    hashListeners.forEach((handler) => handler());
    expect(panels(tabs)).toEqual(['false', 'false', 'true', 'false', 'false']);
    expect(tabs[2].panel.scrollIntoView).toHaveBeenCalled();

    global.window.location.hash = '#skills';
    hashListeners.forEach((handler) => handler());
    expect(panels(tabs)).toEqual(['false', 'false', 'true', 'false', 'false']);
  });

  test('opens the audit panel from its career link and keeps it as the sole tab stop', async () => {
    const tabs = mount('#lab-audit');
    const { initLabTabs } = await import(`${MODULES}/lab-tabs.js`);
    initLabTabs();
    expect(selected(tabs)).toEqual(['false', 'false', 'false', 'false', 'true']);
    expect(tabStops(tabs)).toEqual(['-1', '-1', '-1', '-1', '0']);
    expect(tabs[4].panel.scrollIntoView).toHaveBeenCalled();
  });

  test('does nothing when the page has no lab section', async () => {
    global.document = { querySelector: () => null, getElementById: () => null };
    global.window = { location: { hash: '' }, addEventListener: jest.fn() };
    const { initLabTabs } = await import(`${MODULES}/lab-tabs.js`);
    expect(() => initLabTabs()).not.toThrow();
    expect(global.window.addEventListener).not.toHaveBeenCalled();
  });
});

describe('lab stylesheet', () => {
  const css = read('src', 'styles', 'lab.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/(?:^|\n)\s*([^{}@\n][^{}]*)\{([^}]*)\}/g)].map(
    ([, selector, body]) => ({ selector: selector.trim(), body })
  );
  const hides = ({ body }) => /display:\s*none/.test(body);

  test('hides the tab row only when scripts are off', () => {
    const tabRow = rules.filter((rule) => /\.lab-tabs\b/.test(rule.selector) && hides(rule));
    expect(tabRow.map((rule) => rule.selector)).toEqual(['html:not(.js) .lab-tabs']);
  });

  test('hides unselected panels only under html.js, never with the hidden attribute', () => {
    const panels = rules.filter((rule) => /\.lab-panel\b/.test(rule.selector) && hides(rule));
    expect(panels.map((rule) => rule.selector)).toEqual([
      "html.js .lab-panel[data-selected='false']",
    ]);
    expect(css).not.toMatch(/\[hidden\]/);
  });
});
