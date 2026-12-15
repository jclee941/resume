const { escapeHtml } = require('../template-sanitizer');
const { defaultOwnerIdentity } = require('../owner-identity');

const CONTACT_LABELS = {
  ko: {
    email: '면접 제안 메일 쓰기',
    copy: '주소 복사',
    manual: '이메일 주소를 직접 복사하세요.',
    blog: '블로그',
    newTab: ' (새 탭에서 열림)',
  },
  en: {
    email: 'Email about an interview',
    copy: 'Copy address',
    manual: 'Copy this email address.',
    blog: 'Blog',
    newTab: ' (opens in new tab)',
  },
  ja: {
    email: '面接の案内メールを作成',
    copy: 'アドレスをコピー',
    manual: 'このメールアドレスをコピーしてください。',
    blog: 'ブログ',
    newTab: '（新しいタブで開きます）',
  },
};

/**
 * @typedef {Object} HeroData
 * @property {string} titleEn
 * @property {string} subtitle
 * @property {string} [email]
 */

/**
 * @typedef {Object} InfraItem
 * @property {string} icon
 * @property {string} title
 * @property {string} description
 * @property {string} status
 * @property {string} [url]
 */

/**
 * @typedef {Object} ContactData
 * @property {string} [availability]
 * @property {string[]} [locations]
 * @property {string} [githubBot]
 * @property {string} github
 * @property {string} linkedin
 * @property {string} email
 * @property {string} website
 * @property {string} [blog]
 * @property {string} [blogLabel]
 */

/**
 * Generate hero section HTML from data
 * ✅ FIXED: Added aria-label to email link for accessibility
 * @param {HeroData} heroData - Hero section data
 * @returns {string} HTML string for hero section
 */
function generateHeroContent(heroData) {
  const email = heroData.email || defaultOwnerIdentity().email;
  return `
    <h1 class="hero-name">${escapeHtml(heroData.titleEn)}</h1>
    <h2 class="hero-subtitle">${escapeHtml(heroData.subtitle)}</h2>
    <div class="hero-contact">
       <a href="mailto:${escapeHtml(email)}" class="hero-link" aria-label="Email">${escapeHtml(email)}</a>
    </div>
  `;
}

/**
 * Generate infrastructure cards HTML from data
 * @param {InfraItem[]} infraData - Array of infrastructure objects with {icon, title, description, status, url?}
 * @returns {string} HTML string for infrastructure cards
 */
function generateInfrastructureCards(infraData) {
  if (!infraData || infraData.length === 0) return '';

  return infraData
    .map((item) => {
      const statusClass =
        item.status === 'running' ? 'infra-status--running' : 'infra-status--stopped';
      const statusLabel = item.status === 'running' ? 'RUNNING' : 'STOPPED';
      const titleContent = item.url
        ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer" class="infra-link" aria-label="Open ${escapeHtml(item.title)} (opens in new tab)">${escapeHtml(item.icon)} ${escapeHtml(item.title)} <span class="arrow">↗</span></a>`
        : `<span>${escapeHtml(item.icon)} ${escapeHtml(item.title)}</span>`;

      return `
        <li class="infra-card">
          <div class="infra-header">
            <span class="infra-title">${titleContent}</span>
            <span class="infra-status ${statusClass}">[${statusLabel}]</span>
          </div>
          <p class="infra-desc">${escapeHtml(item.description)}</p>
        </li>`;
    })
    .join('\n');
}

/**
 * Visible handle of a profile URL: its last path segment ("octocat", "@name").
 * LinkedIn's auto-generated slugs ("name-surname-1a2b3c4d") are not handles, so they stay hidden.
 * @param {string | undefined} url
 * @returns {string}
 */
function contactHandle(url) {
  if (!url || !URL.canParse(url)) return '';
  const { hostname, pathname } = new URL(url);
  const segment = pathname.split('/').filter(Boolean).pop() || '';
  let handle = segment;
  try {
    handle = decodeURIComponent(segment);
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
  }
  const generatedLinkedInSlug =
    /(^|\.)linkedin\.com$/.test(hostname) && /-[0-9a-f]{6,}$/i.test(handle);
  return generatedLinkedInSlug ? '' : handle;
}

/**
 * Validate that a link is an http(s) URL before rendering it into markup.
 * @param {string | undefined} value
 * @returns {value is string}
 */
function isHttpUrl(value) {
  return Boolean(value && URL.canParse(value) && /^https?:$/.test(new URL(value).protocol));
}

/**
 * Generate contact grid HTML from data
 * @param {ContactData} contactData - Contact information object
 * @param {'ko' | 'en' | 'ja'} [locale='ko'] - Locale for contact labels.
 * @returns {string} HTML string with accessible footer links
 */
function generateContactGrid(contactData, locale = 'ko') {
  const labels = CONTACT_LABELS[locale];
  const terms = [contactData.availability, ...(contactData.locations || [])]
    .filter(Boolean)
    .map((term) => escapeHtml(String(term)))
    .join(locale === 'ja' ? ' ・ ' : ' · ');
  const email = String(contactData.email || '')
    .replace(/^mailto:/i, '')
    .split('?')[0];
  /**
   * @param {string} href
   * @param {string} name
   * @param {boolean} [fallbackHost=false]
   */
  const link = (href, name, fallbackHost = false) => {
    const rawHandle =
      contactHandle(href) || (fallbackHost && URL.canParse(href) ? new URL(href).hostname : '');
    const handle = escapeHtml(rawHandle);
    const displayText = handle || (/linkedin\.com/i.test(href) ? 'linkedin.com/in' : '');
    const value = displayText ? `<span class="contact-item__value">${displayText}</span>` : '';
    const accessibleName = displayText ? `${name} ${displayText}` : name;
    return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" class="contact-item" aria-label="${accessibleName}${labels.newTab}"><span class="contact-item__label">${name}</span> ${value}</a>`;
  };
  return `
        ${terms ? `<p class="contact-terms">${terms}</p>` : ''}
        ${
          email
            ? `<div class="contact-email">
          <a class="contact-item contact-item--email" href="mailto:${escapeHtml(email)}"><span class="contact-item__label">${labels.email}</span> <span class="contact-item__value">${escapeHtml(email)}</span></a>
          <button class="contact-copy" type="button" data-contact-email="${escapeHtml(email)}" hidden>${labels.copy}</button>
          <span class="contact-copy-status" role="status" aria-live="polite" aria-atomic="true"></span>
          <input class="contact-copy-manual" type="text" readonly hidden aria-label="${labels.manual}" value="${escapeHtml(email)}">
        </div>`
            : ''
        }
        ${link(contactData.github, 'GitHub')}
        ${contactData.githubBot ? link(contactData.githubBot, 'GitHub Bot') : ''}
        ${
          contactData.linkedin && URL.canParse(contactData.linkedin)
            ? link(contactData.linkedin, 'LinkedIn')
            : ''
        }
        ${isHttpUrl(contactData.blog) ? link(contactData.blog, escapeHtml(contactData.blogLabel || labels.blog), true) : ''}
  `;
}

module.exports = {
  generateHeroContent,
  generateInfrastructureCards,
  generateContactGrid,
};
