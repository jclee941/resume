const LABELS = {
  ko: ['사례 링크 복사', '링크를 복사했습니다.', '이 주소를 복사하세요.'],
  en: ['Copy case link', 'Link copied.', 'Copy this address.'],
  ja: ['事例リンクをコピー', 'リンクをコピーしました。', 'このアドレスをコピーしてください。'],
};

/** @param {Element} list */
export function bindProjectSharing(list) {
  for (const card of list.querySelectorAll('.project-item[id]')) {
    let links = card.querySelector('.project-links');
    if (!links) {
      links = document.createElement('div');
      links.className = 'project-links';
      card.append(links);
    }
    appendCopyButton(links, card.querySelector('h3')?.textContent, () => {
      const url = new URL(location.pathname, location.origin);
      url.hash = card.id;
      return url.href;
    });
  }
}

/** @param {HTMLAnchorElement} link */
export function bindCasePermalink(link) {
  if (link.parentElement) appendCopyButton(link.parentElement, link.textContent, () => link.href);
}

/** @param {Element} links @param {string | null | undefined} title @param {() => string} address */
function appendCopyButton(links, title, address) {
  const lang = document.documentElement.lang.split('-')[0];
  const [label, copied, manual] = LABELS[lang === 'en' || lang === 'ja' ? lang : 'ko'];
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'project-link-btn';
  button.textContent = label;
  button.setAttribute('aria-label', [label, title].filter(Boolean).join(' · '));
  const status = document.createElement('span');
  status.className = 'project-share-status';
  status.setAttribute('role', 'status');
  links.append(button, status);
  button.addEventListener('click', async () => {
    const url = address();
    status.replaceChildren();
    try {
      await navigator.clipboard.writeText(url);
      status.textContent = copied;
    } catch {
      const field = document.createElement('input');
      field.readOnly = true;
      field.value = url;
      field.setAttribute('aria-label', manual);
      status.append(manual, field);
      field.focus();
      field.select();
    }
  });
}
