/**
 * Binds the server-rendered lab tabs: WAI-ARIA tabs with automatic activation and roving
 * tabindex. Selection is the `data-selected` attribute on each tab and panel; lab.css collapses
 * unselected panels only under `html.js`, so every panel shows again when scripts are off.
 * @module lab-tabs
 */

const SELECTED = 'data-selected';

/** @type {Record<string, (index: number, count: number) => number>} */
const KEY_TARGETS = {
  ArrowRight: (index, count) => (index + 1) % count,
  ArrowLeft: (index, count) => (index - 1 + count) % count,
  Home: () => 0,
  End: (_index, count) => count - 1,
};

/**
 * @param {HTMLElement[]} tabs
 * @param {HTMLElement} chosen
 * @returns {void}
 */
function selectTab(tabs, chosen) {
  tabs.forEach((tab) => {
    const selected = String(tab === chosen);
    tab.setAttribute('aria-selected', selected);
    tab.setAttribute('tabindex', tab === chosen ? '0' : '-1');
    tab.setAttribute(SELECTED, selected);
    document
      .getElementById(tab.getAttribute('aria-controls') || '')
      ?.setAttribute(SELECTED, selected);
  });
}

/**
 * @param {HTMLElement[]} tabs
 * @returns {HTMLElement | undefined} the tab whose panel id is in the URL hash
 */
function tabFromHash(tabs) {
  const id = window.location.hash.slice(1);
  return id ? tabs.find((tab) => tab.getAttribute('aria-controls') === id) : undefined;
}

/**
 * @returns {void}
 */
export function initLabTabs() {
  const tablist = document.querySelector('.lab-tabs');
  if (!tablist) return;
  const tabs = /** @type {HTMLElement[]} */ (Array.from(tablist.querySelectorAll('.lab-tab')));
  if (tabs.length === 0) return;

  tabs.forEach((tab, index) => {
    tab.removeAttribute('disabled');
    tab.addEventListener('click', () => selectTab(tabs, tab));
    tab.addEventListener('keydown', (event) => {
      const target = KEY_TARGETS[/** @type {KeyboardEvent} */ (event).key];
      if (!target) return;
      event.preventDefault();
      const next = tabs[target(index, tabs.length)];
      selectTab(tabs, next);
      next.focus();
    });
  });

  const initial = tabFromHash(tabs);
  if (initial) selectTab(tabs, initial);
  window.addEventListener('hashchange', () => {
    const tab = tabFromHash(tabs);
    if (!tab) return;
    selectTab(tabs, tab);
    document.getElementById(tab.getAttribute('aria-controls') || '')?.scrollIntoView({
      block: 'start',
    });
  });
}
