function copiedMessage() {
  const lang = document.documentElement.lang.toLowerCase();
  if (lang.startsWith('en')) return 'Address copied.';
  if (lang.startsWith('ja')) return 'コピーしました。';
  return '복사했습니다.';
}

/** @param {ParentNode} [root=document] */
export function initContactCopy(root = document) {
  for (const group of root.querySelectorAll('.contact-email')) {
    const button = group.querySelector('button[data-contact-email]');
    const status = group.querySelector('.contact-copy-status');
    const field = group.querySelector('.contact-copy-manual');
    if (!(button instanceof HTMLButtonElement) || !status || !(field instanceof HTMLInputElement))
      continue;

    button.hidden = false;
    let reset = 0;
    button.addEventListener('click', async () => {
      window.clearTimeout(reset);
      button.classList.remove('is-copied');
      status.textContent = '';
      field.hidden = true;
      try {
        await navigator.clipboard.writeText(field.value);
        status.textContent = copiedMessage();
        button.classList.add('is-copied');
        reset = window.setTimeout(() => {
          button.classList.remove('is-copied');
          status.textContent = '';
        }, 2000);
      } catch {
        field.hidden = false;
        status.textContent = field.getAttribute('aria-label');
        field.focus();
        field.select();
      }
    });
  }
}
