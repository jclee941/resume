function skillLabels() {
  const lang = (document.documentElement.lang || 'ko').toLowerCase();
  if (lang.startsWith('en')) return { grid: 'Skills', picker: 'Skill category' };
  if (lang.startsWith('ja')) return { grid: 'スキル', picker: 'スキル分野' };
  return { grid: '기술 스택', picker: '기술 분야' };
}

/** @param {HTMLElement} container @param {string} caption */
function addSkillPicker(container, caption) {
  const cards = Array.from(container.querySelectorAll('.skill-domain-card'));
  if (cards.length < 2) return;
  const label = document.createElement('label');
  label.className = 'skill-radar__picker';
  label.textContent = caption;
  const select = document.createElement('select');
  select.setAttribute('aria-controls', container.id);
  for (const card of cards) {
    const heading = card.querySelector('h3');
    if (!heading) return;
    select.add(new Option(heading.textContent || '', heading.id));
  }
  label.append(select);
  container.before(label);
  select.addEventListener('change', () => {
    cards[select.selectedIndex].scrollIntoView({
      behavior: 'instant',
      inline: 'start',
      block: 'nearest',
    });
  });

  return () => {
    if (container.scrollWidth <= container.clientWidth) return;
    const start = container.getBoundingClientRect().left;
    const distances = cards.map((card) => Math.abs(card.getBoundingClientRect().left - start));
    // Both rows share a snap point. Keep the chosen row while its column is visible.
    const closest = Math.min(...distances);
    if (distances[select.selectedIndex] > closest + 1) {
      select.selectedIndex = distances.indexOf(closest);
    }
  };
}

/** @param {HTMLElement} container */
function syncCarouselEdge(container) {
  const atEnd =
    container.scrollWidth > container.clientWidth &&
    container.scrollLeft + container.clientWidth >= container.scrollWidth - 4;
  container.classList.toggle('is-scroll-end', atEnd);
}

/** @param {HTMLElement} container */
function syncOverflowTabIndex(container) {
  const hasFocus = container.matches(':focus-within');
  if (hasFocus || container.scrollWidth > container.clientWidth) {
    container.setAttribute('tabindex', '0');
  } else {
    container.removeAttribute('tabindex');
  }
  syncCarouselEdge(container);
}

/**
 * Hydrates the server-rendered skill domain cards and their mobile navigation.
 */
function initSkillRadar() {
  const projectList = document.getElementById('project-list');
  if (projectList) {
    syncCarouselEdge(projectList);
    projectList.addEventListener('scroll', () => syncCarouselEdge(projectList), { passive: true });
  }
  const container = document.getElementById('skill-radar-grid');
  if (!container) return;
  const labels = skillLabels();
  container.setAttribute('role', 'group');
  container.setAttribute('aria-label', labels.grid);
  const syncSelection = addSkillPicker(container, labels.picker);
  const syncLayout = () => {
    syncOverflowTabIndex(container);
    syncSelection?.();
  };
  syncLayout();
  container.addEventListener(
    'scroll',
    () => {
      syncCarouselEdge(container);
      syncSelection?.();
    },
    { passive: true }
  );
  container.addEventListener('focusout', () => syncOverflowTabIndex(container));
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(syncLayout).observe(container);
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', syncLayout, { passive: true });
  }
}

export { initSkillRadar };
