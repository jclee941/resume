const READING_TARGETS =
  'main section[id], .project-item[id], .timeline-company[id], #featured-career, .lab-panel[id], .case-study[id], #finance-response';

function fragmentTarget() {
  try {
    return document.getElementById(decodeURIComponent(window.location.hash.slice(1)));
  } catch {
    return null;
  }
}

/** Only carry fragments that identify content a visitor can read in another language. */
function readingFragment() {
  const hash = window.location.hash;
  const target = hash ? fragmentTarget() : null;
  const readable = target?.matches(READING_TARGETS);
  // The phone switcher scrolls away with the header. A visitor has to return
  // to it to translate an explicitly selected project or demo.
  if (readable && window.matchMedia('(max-width: 768px)').matches) return hash;
  if (!window.scrollY) return '';
  if (readable && target) {
    const box = target.getBoundingClientRect();
    if (
      box.top < window.innerHeight &&
      box.bottom > 0 &&
      box.right > 0 &&
      box.left < window.innerWidth
    )
      return hash;
  }
  const section = document
    .elementFromPoint(window.innerWidth / 2, window.innerHeight / 3)
    ?.closest('main section[id]');
  return section && section.id !== 'hero' ? `#${section.id}` : '';
}

/** @param {string} [fragment] */
export function refreshLanguageLinks(fragment) {
  const links = /** @type {NodeListOf<HTMLAnchorElement>} */ (
    document.querySelectorAll('a.lang-link[hreflang]')
  );
  if (!links.length) return;
  const hash = fragment ?? readingFragment();
  const topic = new URLSearchParams(window.location.search).get('topic');
  links.forEach((link) => {
    const url = new URL(link.href);
    if (topic) url.searchParams.set('topic', topic);
    else url.searchParams.delete('topic');
    url.hash = hash;
    if (link.href !== url.href) link.setAttribute('href', url.pathname + url.search + url.hash);
  });
}

export function initLanguageLinks() {
  const links = /** @type {NodeListOf<HTMLAnchorElement>} */ (
    document.querySelectorAll('a.lang-link[hreflang]')
  );
  if (!links.length) return;

  // A localized page may omit a role or project that was present in the source language.
  if (window.location.hash && !fragmentTarget() && document.referrer) {
    const previous = new URL(document.referrer);
    if (
      previous.origin === window.location.origin &&
      previous.pathname !== window.location.pathname &&
      Array.from(links).some((link) => link.pathname === previous.pathname)
    ) {
      window.history.replaceState(
        window.history.state,
        '',
        window.location.pathname + window.location.search
      );
    }
  }

  // Location changes precede native scroll restoration. Keep the explicit
  // target until activation, when the viewport reflects the reader's position.
  const syncLocation = () =>
    refreshLanguageLinks(fragmentTarget()?.matches(READING_TARGETS) ? window.location.hash : '');
  if (window.location.hash || window.location.search) syncLocation();
  const refresh = () => refreshLanguageLinks();
  window.addEventListener('hashchange', syncLocation);
  window.addEventListener('popstate', syncLocation);
  links.forEach((link) => {
    // Preserve native activation, including opening the link in another tab.
    for (const event of ['focus', 'pointerenter', 'pointerdown', 'click', 'contextmenu']) {
      link.addEventListener(event, refresh);
    }
  });
}
