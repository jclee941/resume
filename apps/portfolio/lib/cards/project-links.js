const { escapeHtml, sanitizeHref } = require('../template-sanitizer');

const LABELS = {
  ko: { project: '프로젝트', demo: '데모', rules: '탐지 룰 원문 보기', lab: '탐지 룰 튜닝 체험' },
  en: {
    project: 'project',
    demo: 'Demo',
    rules: 'Read the detection rules',
    lab: 'Try detection rule tuning',
  },
  ja: {
    project: 'プロジェクト',
    demo: 'デモ',
    rules: '検知ルールの原文を見る',
    lab: '検知ルールの調整を試す',
  },
};

/**
 * @param {string} title
 * @param {string} name
 * @param {'ko' | 'en' | 'ja'} locale
 * @param {boolean} titleLink
 */
function externalName(title, name, locale, titleLink) {
  const target = title.toLowerCase().endsWith(name.toLowerCase()) ? title : `${title} ${name}`;
  if (locale === 'ko') return `${target} 새 탭에서 열기`;
  if (locale === 'ja') return `${target}（新しいタブで開く）`;
  return `${titleLink ? 'View' : 'Open'} ${target} (opens in new tab)`;
}

/**
 * @param {string} title
 * @param {string} label
 * @param {'ko' | 'en' | 'ja'} locale
 */
function evidenceName(title, label, locale) {
  if (locale === 'ja') return `${label}（${title}、新しいタブで開きます）`;
  const newTab = locale === 'ko' ? '새 탭에서 열림' : 'opens in a new tab';
  return `${label} (${title}, ${newTab})`;
}

/** @param {import('./projects').Project} project */
function publicDetectionRulesUrl(project) {
  const repository = (project.githubUrl || project.repoUrl || '').replace(/\/$/, '');
  if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(repository)) return '';
  const file = URL.parse(sanitizeHref(project.detectionRulesUrl || ''));
  return file?.href.startsWith(`${repository}/`) ? file.href : '';
}

/**
 * @param {import('./projects').Project} project
 * @param {'ko' | 'en' | 'ja'} locale
 * @param {string | undefined} githubUrl
 * @param {string | undefined} demoUrl
 * @param {import('./projects').Dashboard[]} dashboards
 */
function renderProjectLinks(project, locale, githubUrl, demoUrl, dashboards) {
  const labels = LABELS[locale];
  const title = project.title || project.name || labels.project;
  const onlyDashboard = dashboards.length === 1 ? dashboards[0] : undefined;
  const primary = [demoUrl, onlyDashboard?.url, githubUrl].find(
    (url) => url && (dashboards.length < 2 || !dashboards.some((d) => d.url === url))
  );
  const primaryUrl = sanitizeHref(primary || '');
  const primaryName = primary === demoUrl ? labels.demo : onlyDashboard?.name || labels.project;
  const titleElement = primaryUrl
    ? `<a href="${escapeHtml(primaryUrl)}" target="_blank" rel="noopener noreferrer" class="project-link-title" aria-label="${escapeHtml(externalName(title, primaryName, locale, true))}">${escapeHtml(title)}<span class="arrow" aria-hidden="true">↗</span></a>`
    : `<span class="project-title-text">${escapeHtml(title)}</span>`;
  const seen = new Set([primaryUrl.replace(/\/$/, '')]);
  const links = [];
  /** @param {string | undefined} rawUrl @param {string} label @param {string} [name] */
  function addExternal(rawUrl, label, name) {
    const url = sanitizeHref(rawUrl || '');
    const key = url.replace(/\/$/, '');
    if (!url || !label || seen.has(key)) return;
    seen.add(key);
    links.push(
      `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" class="project-link-btn" aria-label="${escapeHtml(name ?? externalName(title, label, locale, false))}">${escapeHtml(label)}<span class="arrow" aria-hidden="true">↗</span></a>`
    );
  }

  const githubName = locale === 'en' ? 'GitHub repository' : 'GitHub';
  addExternal(githubUrl, 'GitHub', externalName(title, githubName, locale, false));
  const rulesUrl = publicDetectionRulesUrl(project);
  if (rulesUrl) {
    addExternal(rulesUrl, labels.rules, evidenceName(title, labels.rules, locale));
    links.push(`<a href="#lab-detection" class="project-link-btn">${labels.lab}</a>`);
  }
  if (project.evidence) {
    const label = project.evidence.labels[locale];
    addExternal(project.evidence.url, label, evidenceName(title, label, locale));
  }
  for (const dashboard of dashboards) addExternal(dashboard.url, dashboard.name);

  return {
    titleElement,
    projectLinks: links.length ? `<div class="project-links">${links.join('')}</div>` : '',
  };
}

module.exports = { publicDetectionRulesUrl, renderProjectLinks };
