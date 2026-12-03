const { createFakeDocument, createFakeElement } = require('../../helpers/fake-dom');
const { generateProjectMore } = require('../../../apps/portfolio/lib/cards/disclosures');

const MODULES = '../../../apps/portfolio/src/scripts/modules';
let initProjectMore;
let revealProjectTarget;
let bindRoleControls;
let role;

beforeAll(async () => {
  ({ initProjectMore, revealProjectTarget } = await import(`${MODULES}/project-more.js`));
  ({ bindRoleControls } = await import(`${MODULES}/recruiter-role-interactions.js`));
  const { getRoleProfiles } = await import(`${MODULES}/recruiter-enhancements-data.js`);
  global.document = createFakeDocument({ lang: 'ko' });
  role = getRoleProfiles()[0].id;
});

afterEach(() => {
  delete global.document;
  delete global.window;
});

function page(locale, matchedExtras = 6) {
  const root = createFakeElement('main');
  const list = root.appendChild(createFakeElement('ul'));
  list.className = 'project-list';
  list.scrollWidth = 600;
  list.clientWidth = 600;
  const cards = Array.from({ length: 13 }, (_, index) => {
    const card = list.appendChild(createFakeElement('li'));
    card.className = index < 3 ? 'project-item' : 'project-item project-item--collapsed';
    if (index >= 3) card.setAttribute('data-project-extra', 'true');
    if (index >= 3 && index < 3 + matchedExtras) card.setAttribute('data-role', role);
    card.appendChild(createFakeElement('div')).className = 'project-header';
    return card;
  });
  const wrapper = root.appendChild(createFakeElement('div'));
  wrapper.className = 'project-more';
  const toggle = wrapper.appendChild(createFakeElement('button'));
  toggle.className = 'project-more-btn';
  toggle.setAttribute('aria-expanded', 'false');
  const html = generateProjectMore('<li data-project-extra="true"></li>'.repeat(10), locale);
  for (const [attribute, value] of Object.entries({
    labelClosed: 'data-label-closed',
    labelOpen: 'data-label-open',
    labelClosedTemplate: 'data-label-closed-template',
  })) {
    toggle.dataset[attribute] = new RegExp(`${value}="([^"]+)"`).exec(html)[1];
  }
  const chip = createFakeElement('button');
  chip.setAttribute('data-role-filter', role);
  chip.setAttribute('aria-pressed', 'false');
  global.document = {
    ...createFakeDocument({ lang: locale }),
    querySelector: (selector) => {
      if (selector === '#projects .project-list, #project-list') return list;
      if (selector === '#projects') return null;
      return root.querySelector(selector);
    },
    querySelectorAll: (selector) => (selector === '.role-chip' ? [chip] : []),
  };
  global.window = {
    location: new URL('https://resume.example.com/'),
    history: { pushState: jest.fn() },
    addEventListener: jest.fn(),
    matchMedia: () => ({ matches: true }),
  };
  initProjectMore();
  bindRoleControls(cards, new Map([[role, matchedExtras]]));
  return { list, cards, toggle, wrapper, chip };
}

test.each([
  ['ko', '프로젝트 4개 더 보기', '프로젝트 10개 더 보기'],
  ['en', 'Show 4 more projects', 'Show 10 more projects'],
  ['ja', '他4件のプロジェクトを表示', '他10件のプロジェクトを表示'],
])('%s reports remaining projects after topic selection and reset', (locale, selected, initial) => {
  const { toggle, chip } = page(locale);
  expect(toggle.textContent).toBe(initial);
  chip.click();
  expect(toggle.textContent).toBe(selected);
  chip.click();
  expect(toggle.textContent).toBe(initial);
});

test.each([
  ['ko', '프로젝트 4개 더 보기', '접기'],
  ['en', 'Show 4 more projects', 'Show fewer'],
  ['ja', '他4件のプロジェクトを表示', '閉じる'],
])('%s keeps projects expanded during topic changes', (locale, selected, less) => {
  const { list, toggle, chip } = page(locale);
  toggle.click();
  chip.click();
  expect(toggle.textContent).toBe(less);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(list.classList.contains('is-expanded')).toBe(true);
  toggle.click();
  expect(toggle.textContent).toBe(selected);
});

test.each([false, true])('hides an empty disclosure and preserves expanded=%s', (open) => {
  const { toggle, wrapper, chip } = page('en', 10);
  if (open) toggle.click();
  chip.click();
  expect(wrapper.hidden).toBe(true);
  expect(toggle.getAttribute('aria-expanded')).toBe(String(open));
  chip.click();
  expect(wrapper.hidden).toBe(false);
  expect(toggle.textContent).toBe(open ? 'Show fewer' : 'Show 10 more projects');
});

test('reveals a shared extra project while preserving the selected topic count', () => {
  const { cards, toggle, chip } = page('en');
  chip.click();
  cards[12].scrollIntoView = jest.fn();
  expect(revealProjectTarget(cards[12])).toBe(true);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(toggle.textContent).toBe('Show fewer');
  toggle.click();
  expect(toggle.textContent).toBe('Show 4 more projects');
});
