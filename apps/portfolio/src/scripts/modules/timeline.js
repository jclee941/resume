import { bindDisclosure } from './disclosure.js';

const EXPANDED_CLASS = 'is-expanded';
const OLDER_VISIBLE_CLASS = 'is-older-visible';

/** Reveal the referenced role even when it is behind the earlier-roles disclosure.
 * @param {HTMLElement} target
 */
export function revealCareerTarget(target) {
  const node = target.closest('.timeline-node');
  if (!node) return;
  if (node.classList.contains('timeline-node--older')) {
    const more = document.querySelector('.timeline-more-btn[aria-expanded="false"]');
    if (more instanceof HTMLButtonElement) more.click();
  }
  const details = node.querySelector('.timeline-expand-btn[aria-expanded="false"]');
  if (details instanceof HTMLButtonElement) details.click();
}

/**
 * Binds behaviour to the server-rendered career timeline. The list is never replaced, so the
 * first rendered surface is the settled one.
 * @returns {void}
 */
export function initCareerTimeline() {
  const timeline = document.querySelector('.incident-timeline');
  if (!timeline) return;

  timeline.querySelectorAll('.timeline-expand-btn').forEach((button) => {
    const node = button.closest('.timeline-node');
    const card = button.closest('.timeline-card');
    if (!node || !card) return;
    const details = document.getElementById(button.getAttribute('aria-controls') || '');
    details?.setAttribute('aria-hidden', 'true');
    bindDisclosure(/** @type {HTMLElement} */ (button), {
      owner: node,
      openClass: EXPANDED_CLASS,
      animate: [card],
      onChange: (open) => details?.setAttribute('aria-hidden', String(!open)),
    });
  });

  const older = document.querySelector(`.timeline-more-btn[aria-controls="${timeline.id}"]`);
  if (older) {
    bindDisclosure(/** @type {HTMLElement} */ (older), {
      owner: timeline,
      openClass: OLDER_VISIBLE_CLASS,
      animate: [timeline],
    });
  }

  function followCareerHash() {
    const id = window.location.hash.slice(1);
    if (!id.startsWith('career-')) return;
    const target = document.getElementById(id);
    if (!target?.matches('.timeline-company')) return;
    revealCareerTarget(target);
    target.scrollIntoView({ block: 'start' });
    target.focus({ preventScroll: true });
  }
  followCareerHash();
  window.addEventListener('hashchange', followCareerHash);
}
