import { bindDisclosure } from './disclosure.js';
import { bindProjectSharing } from './project-sharing.js';

/** @type {((open: boolean) => void) | undefined} */
let setProjectsOpen;

/** @param {HTMLElement | null} card */
export function revealProjectTarget(card) {
  if (!card?.classList.contains('project-item')) return false;
  if (card.hasAttribute('data-project-extra')) setProjectsOpen?.(true);
  const title = card.querySelector('h3');
  if (title) {
    title.tabIndex = -1;
    title.focus({ preventScroll: true });
  }
  card.scrollIntoView({ block: 'start', inline: 'start' });
  return true;
}

function revealSharedProject() {
  const hash = window.location.hash;
  if (!hash.startsWith('#project-')) return;
  let id;
  try {
    id = decodeURIComponent(hash.slice(1));
  } catch {
    return;
  }
  revealProjectTarget(document.getElementById(id));
}

/**
 * Binds the server-rendered "show more projects" button. Korean pages also reveal the case-study
 * deep dives mounted after the list; they stay out of view until the disclosure opens.
 */
export function initProjectMore() {
  const list = document.querySelector('#projects .project-list, #project-list');
  if (!list) return;
  const button = document.querySelector('.project-more-btn');
  if (button) {
    const caseStudies = /** @type {HTMLElement | null} */ (
      document.querySelector('.case-study-deep-dives')
    );
    if (caseStudies) caseStudies.hidden = true;
    setProjectsOpen = bindDisclosure(/** @type {HTMLElement} */ (button), {
      owner: list,
      openClass: 'is-expanded',
      animate: caseStudies ? [list, caseStudies] : [list],
      onChange: (open) => {
        if (caseStudies) caseStudies.hidden = !open;
      },
    });
  }
  if (list.querySelector('.project-item[id]')) {
    bindProjectSharing(list);
    window.addEventListener('hashchange', revealSharedProject);
    revealSharedProject();
    if (window.location.hash.startsWith('#project-') && document.readyState !== 'complete') {
      // Native fragment navigation can clear the heading focus after DOMContentLoaded.
      window.addEventListener(
        'load',
        () => {
          if (document.activeElement === document.body) revealSharedProject();
        },
        { once: true }
      );
    }
  }
}
