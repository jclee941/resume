import { getRoleProfiles } from './recruiter-enhancements-data.js';
import { roleProofCountText } from './recruiter-role-proofs.js';
import { flipReorder, scrollBehavior } from './recruiter-role-motion.js';
import { syncMatchBadges } from './recruiter-match-badge.js';
import { refreshProjectMore } from './project-more.js';
import { refreshLanguageLinks } from './language-links.js';

/**
 * @param {Element[]} cards
 */
function clearRoleFocus(cards) {
  cards.forEach((card) => card.classList.remove('is-role-match', 'is-role-dimmed'));
}

/**
 * @param {Element} card
 * @returns {number}
 */
function getOriginalIndex(card) {
  return Number.parseInt(card.getAttribute('data-original-index') || '0', 10);
}

/**
 * @param {Element[]} cards
 */
function recordOriginalOrder(cards) {
  cards.forEach((card, index) => {
    if (card.getAttribute('data-original-index') === null) {
      card.setAttribute('data-original-index', String(index));
    }
  });
}

/**
 * @param {Element} card
 * @param {string} role
 * @returns {boolean}
 */
function cardMatchesRole(card, role) {
  const roles = (card.getAttribute('data-role') || '').split(/\s+/).filter(Boolean);
  return roles.includes(role);
}

/**
 * @param {Element[]} orderedCards
 */
function applyCardOrder(orderedCards) {
  const list = orderedCards[0]?.parentElement;
  if (!list) return;
  orderedCards.forEach((card) => {
    list.appendChild(card);
  });
  list.scrollLeft = 0;
}

/**
 * @param {Element[]} cards
 * @param {string} [role]
 * @returns {Element[]}
 */
function reorderCardsForRole(cards, role) {
  const sortedByOriginal = [...cards].sort(
    (left, right) => getOriginalIndex(left) - getOriginalIndex(right)
  );
  if (!role) {
    applyCardOrder(sortedByOriginal);
    return sortedByOriginal;
  }
  const matches = sortedByOriginal.filter((card) => cardMatchesRole(card, role));
  const nonMatches = sortedByOriginal.filter((card) => !cardMatchesRole(card, role));
  const ordered = [...matches, ...nonMatches];
  applyCardOrder(ordered);
  return ordered;
}

/**
 * @param {{ id: string, label: string }} role
 * @param {string} countText
 * @returns {string}
 */
function selectedRoleStatusText(role, countText) {
  const lang = (document.documentElement.lang || 'ko').toLowerCase();
  if (lang.startsWith('en')) return `${role.label} selected: ${countText}.`;
  if (lang.startsWith('ja')) return `${role.label}を選択: ${countText}`;
  return `${role.label} 선택됨: ${countText}`;
}

/**
 * @param {{ id: string, label: string } | undefined} role
 */
function setRoleHistoryState(role) {
  const state = { ...window.history.state, projectAnchor: 'projects' };
  const url = new URL(window.location.href);
  url.hash = 'projects';
  if (role) {
    url.searchParams.set('topic', role.id);
    state.selectedRole = role.id;
    state.selectedRoleLabel = role.label;
  } else {
    url.searchParams.delete('topic');
    delete state.selectedRole;
    delete state.selectedRoleLabel;
  }
  window.history.pushState(state, '', url);
  refreshLanguageLinks(url.hash);
}

/**
 * @param {Element[]} cards
 */
function scrollCarouselToStart(cards) {
  const list = cards[0]?.parentElement;
  if (!list || list.scrollWidth <= list.clientWidth) return;
  list.scrollTo?.({ left: 0, behavior: scrollBehavior() });
}

/**
 * On phones the project list scrolls sideways; bring the first visible match into view.
 * @param {Element[]} cards
 */
function scrollCarouselToFirstMatch(cards) {
  const list = cards[0]?.parentElement;
  if (!list || list.scrollWidth <= list.clientWidth) return;
  const match = cards.find(
    (card) => card.classList.contains('is-role-match') && card.getClientRects().length > 0
  );
  if (!match) {
    list.scrollTo?.({ left: 0, behavior: scrollBehavior() });
    return;
  }
  const offset = match.getBoundingClientRect().left - list.getBoundingClientRect().left;
  list.scrollTo({ left: list.scrollLeft + offset, behavior: scrollBehavior() });
}

/**
 * @param {Element[]} cards
 * @param {Map<string, number>} proofCounts
 */
export function bindRoleControls(cards, proofCounts) {
  recordOriginalOrder(cards);
  const buttons = /** @type {HTMLButtonElement[]} */ (
    Array.from(document.querySelectorAll('.role-chip'))
  );
  const roleProfiles = getRoleProfiles();
  const status = document.querySelector('[data-role-status]');
  const evidence = /** @type {NodeListOf<HTMLAnchorElement>} */ (
    document.querySelectorAll('[data-evidence-for]')
  );
  if (!buttons.length || buttons[0].dataset.roleFilterBound === 'true') return;

  /** @param {HTMLButtonElement | undefined} button @param {boolean} interactive */
  function applySelection(button, interactive) {
    const role = button?.getAttribute('data-role-filter') || '';
    const profile = roleProfiles.find((candidate) => candidate.id === role);
    const selected = profile && {
      ...profile,
      label: button?.querySelector('.role-chip__label')?.textContent?.trim() || profile.label,
    };
    buttons.forEach((candidate) =>
      candidate.setAttribute('aria-pressed', String(candidate === button && Boolean(selected)))
    );
    const render = () => {
      evidence.forEach((link) => {
        link.hidden = !selected || !link.dataset.evidenceFor?.split(' ').includes(role);
      });
      clearRoleFocus(cards);
      if (selected) {
        cards.forEach((card) =>
          card.classList.add(cardMatchesRole(card, role) ? 'is-role-match' : 'is-role-dimmed')
        );
      }
      syncMatchBadges(cards, (card) => card.classList.contains('is-role-match'));
      const ordered = reorderCardsForRole(cards, selected?.id);
      refreshProjectMore();
      if (status) {
        status.textContent = selected
          ? selectedRoleStatusText(selected, roleProofCountText(proofCounts, role))
          : '';
      }
      if (interactive && selected) scrollCarouselToFirstMatch(ordered);
    };
    const list = cards[0]?.parentElement;
    if (interactive && list) flipReorder(list, cards, render);
    else render();
    if (interactive) {
      setRoleHistoryState(selected);
      if (selected) {
        document
          .querySelector('#projects')
          ?.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
      } else scrollCarouselToStart(cards);
    }
  }

  function restoreSelection() {
    const topic = new URLSearchParams(window.location.search).get('topic');
    const target = buttons.find((button) => button.getAttribute('data-role-filter') === topic);
    const active = buttons.find((button) => button.getAttribute('aria-pressed') === 'true');
    if (target !== active) applySelection(target, false);
  }
  buttons.forEach((button) => {
    button.dataset.roleFilterBound = 'true';
    button.addEventListener('click', () =>
      applySelection(button.getAttribute('aria-pressed') === 'true' ? undefined : button, true)
    );
    button.disabled = false;
  });
  window.addEventListener('popstate', restoreSelection);
  restoreSelection();
}
