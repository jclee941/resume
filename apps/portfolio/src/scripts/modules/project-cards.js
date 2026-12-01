import { createDeepDiveOverlay } from './project-deep-dive-overlay.js';

export function initProjectCards() {
  const overlay = createDeepDiveOverlay();
  document.querySelectorAll('details[data-case-id]').forEach((element) => {
    const detail = /** @type {HTMLDetailsElement} */ (element);
    const text = (/** @type {string} */ selector) =>
      detail.querySelector(selector)?.textContent || '';
    const stack = Array.from(
      detail.querySelectorAll('.case-study__tools li'),
      (item) => item.textContent || ''
    );
    const project = {
      id: detail.dataset.caseId,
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
      tools: stack.map((name) => ({ icon: 'code', name })),
    };
    const button = /** @type {HTMLButtonElement | null} */ (
      detail.querySelector('.case-study__open')
    );
    if (button) {
      button.hidden = false;
      button.addEventListener('click', () => overlay.open(project));
    }
    document.querySelectorAll('[data-case-link]').forEach((link) => {
      if (link.getAttribute('data-case-link') !== project.id) return;
      link.addEventListener('click', (event) => {
        if (
          !(event instanceof MouseEvent) ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        event.preventDefault();
        detail.open = true;
        if (window.location.hash !== `#${detail.id}`) history.pushState(null, '', `#${detail.id}`);
        overlay.open(project);
      });
    });
  });
  const revealHash = () => {
    const target = document.getElementById(window.location.hash.slice(1));
    if (target instanceof HTMLDetailsElement && target.matches('[data-case-id]'))
      target.open = true;
  };
  window.addEventListener('hashchange', revealHash);
  window.addEventListener('popstate', () => {
    overlay.close();
    revealHash();
  });
  revealHash();
}
