const LABELS = {
  ko: ['사례 링크 복사', '링크를 복사했습니다.', '이 주소를 복사하세요.'],
  en: ['Copy case link', 'Link copied.', 'Copy this address.'],
  ja: ['事例リンクをコピー', 'リンクをコピーしました。', 'このアドレスをコピーしてください。'],
};

/** @param {Element} list */
export function bindProjectSharing(list) {
  const lang = document.documentElement.lang.split('-')[0];
  const [label, copied, manual] = LABELS[lang === 'en' || lang === 'ja' ? lang : 'ko'];
  for (const card of list.querySelectorAll('.project-item[id]')) {
    let links = card.querySelector('.project-links');
    if (!links) {
      links = document.createElement('div');
      links.className = 'project-links';
      card.append(links);
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'project-link-btn';
    button.textContent = label;
    const title = card.querySelector('h3')?.textContent?.trim();
    button.setAttribute('aria-label', [label, title].filter(Boolean).join(' · '));
    const status = document.createElement('span');
    status.className = 'project-share-status';
    status.setAttribute('role', 'status');
    links.append(button, status);
    button.addEventListener('click', async () => {
      const url = new URL(location.pathname, location.origin);
      url.hash = card.id;
      status.replaceChildren();
      try {
        await navigator.clipboard.writeText(url.href);
        status.textContent = copied;
      } catch {
        const field = document.createElement('input');
        field.readOnly = true;
        field.value = url.href;
        field.setAttribute('aria-label', manual);
        status.append(manual, field);
        field.focus();
        field.select();
      }
    });
  }
}
