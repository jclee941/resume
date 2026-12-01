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

export function refreshProjectMore() {
  const button = /** @type {HTMLElement | null} */ (document.querySelector('.project-more-btn'));
  const list = document.querySelector('#projects .project-list, #project-list');
  if (!button || !list) return;
  const remaining = Array.from(list.querySelectorAll('.project-item--collapsed')).filter(
    (card) => !card.classList.contains('is-role-match')
  ).length;
  const template = button.dataset.labelClosedTemplate;
  if (template) button.dataset.labelClosed = template.replace('{count}', String(remaining));
  const open = list.classList.contains('is-expanded');
  button.textContent = (open ? button.dataset.labelOpen : button.dataset.labelClosed) ?? '';
  const wrapper = /** @type {HTMLElement | null} */ (button.closest('.project-more'));
  if (wrapper) wrapper.hidden = remaining === 0;
}

/** Binds the server-rendered "show more projects" button. */
export function initProjectMore() {
  const list = document.querySelector('#projects .project-list, #project-list');
  if (!list) return;
  const button = document.querySelector('.project-more-btn');
  if (button) {
    setProjectsOpen = bindDisclosure(/** @type {HTMLElement} */ (button), {
      owner: list,
      openClass: 'is-expanded',
      onChange: refreshProjectMore,
    });
    refreshProjectMore();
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
