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
  if (locale === 'ko') return escapeHtml(`${target} 새 탭에서 열기`);
  if (locale === 'ja') return escapeHtml(`${target}（新しいタブで開く）`);
  return escapeHtml(`${titleLink ? 'View' : 'Open'} ${target} (opens in new tab)`);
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
  const title = escapeHtml(project.title);
  const onlyDashboard = dashboards.length === 1 ? dashboards[0] : undefined;
  const primary = [demoUrl, onlyDashboard?.url, githubUrl].find(
    (url) => url && (dashboards.length < 2 || !dashboards.some((d) => d.url === url))
  );
  const primaryUrl = sanitizeHref(primary || '');
  const primaryName = primary === demoUrl ? labels.demo : onlyDashboard?.name || labels.project;
  const titleElement = primaryUrl
    ? `<a href="${escapeHtml(primaryUrl)}" target="_blank" rel="noopener noreferrer" class="project-link-title" aria-label="${externalName(project.title, primaryName, locale, true)}">${title}<span class="arrow" aria-hidden="true">↗</span></a>`
    : `<span class="project-title-text">${title}</span>`;
  const seen = new Set([primaryUrl.replace(/\/$/, '')]);
  const links = [];
  /** @param {string | undefined} rawUrl @param {string} label @param {string} [name] */
  function addExternal(rawUrl, label, name = label) {
    const url = sanitizeHref(rawUrl || '');
    const key = url.replace(/\/$/, '');
    if (!url || !label || seen.has(key)) return;
    seen.add(key);
    links.push(
      `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" class="project-link-btn" aria-label="${externalName(project.title, name, locale, false)}">${escapeHtml(label)}<span class="arrow" aria-hidden="true">↗</span></a>`
    );
  }

  addExternal(githubUrl, 'GitHub', locale === 'en' ? 'GitHub repository' : 'GitHub');
  const rulesUrl = publicDetectionRulesUrl(project);
  if (rulesUrl) {
    addExternal(rulesUrl, labels.rules);
    links.push(`<a href="#lab-detection" class="project-link-btn">${labels.lab}</a>`);
  }
  if (project.evidence) addExternal(project.evidence.url, project.evidence.labels[locale]);
  for (const dashboard of dashboards) addExternal(dashboard.url, dashboard.name);

  return {
    titleElement,
    projectLinks: links.length ? `<div class="project-links">${links.join('')}</div>` : '',
  };
}

module.exports = { publicDetectionRulesUrl, renderProjectLinks };
