import { createDeepDiveOverlay } from './project-deep-dive-overlay.js';
import { revealCareerTarget } from './timeline.js';
import { bindCasePermalink } from './project-sharing.js';

export function initProjectCards() {
  let dismissing = false;
  const overlay = createDeepDiveOverlay(() => {
    if (dismissing) return;
    dismissing = true;
    history.back();
  });
  /** @type {Map<string, (index: number) => HTMLElement | undefined>} */
  const cases = new Map();
  /** @type {{ launcher: HTMLElement, scroll: number } | null} */
  let origin = null;
  document.querySelectorAll('details[data-case-id]').forEach((element) => {
    const detail = /** @type {HTMLDetailsElement} */ (element);
    const permalink = /** @type {HTMLAnchorElement | null} */ (
      detail.querySelector('.case-permalink')
    );
    if (permalink) bindCasePermalink(permalink);
    const text = (/** @type {string} */ selector) =>
      detail.querySelector(selector)?.textContent || '';
    const stack = Array.from(
      detail.querySelectorAll('.case-study__tools li'),
      (item) => item.textContent || ''
    );
    const project = {
      id: detail.dataset.caseId,
      permalink,
      title: text('.case-study__title'),
      period: text('.case-study__period'),
      icon: detail.dataset.caseIcon || 'layers',
      stack,
      description: text('.case-study__description'),
      decisions: text('.case-study__decisions'),
      achievements: Array.from(
        detail.querySelectorAll('.case-study__outcomes li'),
        (item) => item.textContent || ''
      ),
      metrics: [],
      architecture: text('.case-study__architecture'),
      architectureElement: /** @type {HTMLElement | null} */ (
        detail.querySelector('.case-study__architecture .architecture-flow')
      ),
      tools: stack.map((name) => ({ icon: 'code', name })),
    };
    const button = /** @type {HTMLButtonElement | null} */ (
      detail.querySelector('.case-study__open')
    );
    if (!button) return;
    button.hidden = false;
    const links = Array.from(document.querySelectorAll('a[data-case-link]')).filter(
      (link) => link.getAttribute('data-case-link') === project.id
    );
    const launchers = [button, .../** @type {HTMLAnchorElement[]} */ (links)];
    cases.set(detail.id, (index) => {
      const launcher = launchers[index];
      if (!launcher) return;
      if (launcher === button) detail.open = true;
      overlay.open(project, launcher);
      return launcher;
    });
    launchers.forEach((launcher, index) => {
      launcher.addEventListener('click', (event) => {
        if (
          launcher !== button &&
          event instanceof MouseEvent &&
          (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
        )
          return;
        event.preventDefault();
        if (origin) return;
        history.pushState(
          { ...history.state, caseDialog: { id: detail.id, index, scroll: window.scrollY } },
          '',
          `#${detail.id}`
        );
        syncCase();
      });
    });
  });
  function syncCase() {
    const id = window.location.hash.slice(1);
    const state = history.state?.caseDialog;
    if (state?.id === id && cases.has(id)) {
      if (!origin) {
        const launcher = cases.get(id)?.(state.index);
        if (launcher) origin = { launcher, scroll: state.scroll };
      }
      return;
    }
    if (origin) {
      const { launcher, scroll } = origin;
      origin = null;
      dismissing = false;
      if (launcher.closest('.timeline-node') && !launcher.getClientRects().length)
        revealCareerTarget(launcher);
      overlay.close();
      // Fragment handlers and native scroll restoration run after popstate.
      const returnUrl = window.location.href;
      requestAnimationFrame(() => {
        // A new fragment navigation owns the focus and scroll position now.
        if (origin || window.location.href !== returnUrl) return;
        if (document.activeElement !== launcher) launcher.focus({ preventScroll: true });
        window.scrollTo({ top: scroll, behavior: 'instant' });
      });
    }
    const target = document.getElementById(id);
    if (target instanceof HTMLDetailsElement && target.matches('[data-case-id]')) {
      target.open = true;
    }
  }
  window.addEventListener('hashchange', syncCase);
  window.addEventListener('popstate', syncCase);
  syncCase();
}
