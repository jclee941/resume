const { escapeHtml } = require('../template-sanitizer');
const { renderCaseArchitecture } = require('./architecture');
const {
  CASE_STUDIES = [],
  AUDIT_CASE,
  FINANCE_CAREER_ID,
  SHARE_CASE_IDS,
} = require('../hero-content-data');
const { financeTitle, financeCaseContent } = require('./finance-case');
const { casePermalink } = require('./case-permalink');

/** @typedef {{slug: string, id: string, locale: 'ko'|'en'|'ja', title: string, description: string, body: string, period: string}} SharedCase */

const COPY = {
  ko: {
    title: '운영 사례 심층 검토',
    open: '상세 검토',
    outcomes: '구현과 운영 결과',
    decisions: '설계 판단과 운영 인계',
    flow: '구성 흐름',
    tools: '사용 도구',
    all: '전체 사례 보기',
    audit: '감사 증빙 검토 데모',
    featuredTitle: '주요 사례 심층 검토',
  },
  en: {
    title: 'Operational case studies',
    open: 'Review details',
    outcomes: 'Implementation and operational outcomes',
    decisions: 'Design decisions and handoff',
    flow: 'Architecture flow',
    tools: 'Tools used',
    all: 'Browse all case studies',
    audit: 'Review audit evidence',
    featuredTitle: 'Featured case studies',
  },
  ja: {
    title: '運用事例の詳細',
    open: '詳細を見る',
    outcomes: '実装と運用の成果',
    decisions: '設計判断と運用引き継ぎ',
    flow: '構成フロー',
    tools: '使用ツール',
    all: 'すべての事例を見る',
    audit: '監査証跡レビュー',
    featuredTitle: '主要事例の詳細',
  },
};

/** @param {{ id?: string, company?: string }} career @param {'ko' | 'en' | 'ja'} locale */
function renderCareerCaseLinks(career, locale) {
  const labels = COPY[locale];
  const related = CASE_STUDIES.filter((item) => item.career && item.sourceId === career.id);
  const links = related.map(
    (item) =>
      `<a href="#case-${escapeHtml(item.id)}" data-case-link="${escapeHtml(item.id)}">${escapeHtml(item.titles[locale])}</a>`
  );
  if (AUDIT_CASE && career.id === AUDIT_CASE.careerId) {
    links.push(`<a href="#lab-audit">${labels.audit}</a>`);
  }
  if (FINANCE_CAREER_ID && career.id === FINANCE_CAREER_ID) {
    links.push(`<a href="#finance-response">${financeTitle(locale)}</a>`);
  }
  if (!links.length) return '';
  links.push(`<a href="#case-studies">${labels.all}</a>`);
  const company = career.company ? `${escapeHtml(career.company)} — ` : '';
  return `<nav class="career-case-links" aria-label="${company}${labels.title}">${links.join('')}</nav>`;
}

/**
 * @param {{ careers?: Array<{id?: string, period: string, description?: string, achievements?: string[]}>, projects?: Array<{id?: string, period?: string, description?: string, achievements?: string[], businessImpact?: string}> }} data
 * @param {'ko' | 'en' | 'ja'} locale
 * @param {SharedCase[]} [sharedCases]
 */
function generateCaseStudies(data, locale, sharedCases = []) {
  const labels = COPY[locale];
  const cases = CASE_STUDIES.map((item) => {
    const source = (data[item.career ? 'careers' : 'projects'] || []).find(
      (entry) => entry.id === item.sourceId
    );
    if (!source) return '';
    const title = item.titles[locale];
    const description = source.description || '';
    const outcomes =
      'businessImpact' in source && source.businessImpact
        ? [source.businessImpact]
        : source.achievements || [];
    const stack = item.stack;
    // The same evidence sits below the portfolio's h2 or a standalone page's h1.
    const architecture = renderCaseArchitecture(item.architecture, locale);
    /** @param {'h2'|'h3'} heading */
    const renderBody = (heading) =>
      [
        '<div class="case-study__body">',
        `<p class="case-study__description">${escapeHtml(description)}</p>`,
        `<${heading}>${labels.decisions}</${heading}>`,
        `<p class="case-study__decisions">${escapeHtml(item.decisions[locale])}</p>`,
        outcomes.length
          ? `<${heading}>${labels.outcomes}</${heading}><ul class="case-study__outcomes">${outcomes.map((text) => `<li>${escapeHtml(text)}</li>`).join('')}</ul>`
          : '',
        `<${heading}>${labels.flow}</${heading}>${architecture}`,
        `<${heading}>${labels.tools}</${heading}>`,
        `<ul class="case-study__tools">${stack.map((tool) => `<li>${escapeHtml(tool)}</li>`).join('')}</ul>`,
        '</div>',
      ].join('');
    const body = renderBody('h3');
    const slug = item.id === SHARE_CASE_IDS?.securityOperations ? 'security-operations' : '';
    if (slug) {
      const [lead] = new Intl.Segmenter(locale, { granularity: 'sentence' }).segment(
        item.decisions[locale]
      );
      sharedCases.push({
        slug,
        id: item.id,
        locale,
        title,
        description: lead?.segment.trim() || description,
        body: renderBody('h2'),
        period: source.period || '',
      });
    }
    return `<details class="case-study" id="case-${escapeHtml(item.id)}" data-case-id="${escapeHtml(item.id)}" data-case-icon="${escapeHtml(item.icon)}"><summary><span class="case-study__title">${escapeHtml(title)}</span><span class="case-study__period">${escapeHtml(source.period || '')}</span></summary>${body}${slug ? casePermalink(slug, locale) : ''}<button type="button" class="case-study__open" aria-haspopup="dialog" hidden>${labels.open}</button></details>`;
  }).join('');
  const financeCareer = data.careers?.find(
    (entry) => FINANCE_CAREER_ID && entry.id === FINANCE_CAREER_ID
  );
  let financeCase = '';
  if (financeCareer) {
    const slug = 'finance-contract';
    const content = financeCaseContent(financeCareer, locale);
    sharedCases.push({
      slug,
      id: slug,
      locale,
      ...financeCaseContent(financeCareer, locale, 'h2'),
      period: financeCareer.period,
    });
    financeCase = `<details class="case-study" id="case-finance-contract" data-case-id="finance-contract"><summary><span class="case-study__title">${escapeHtml(content.title)}</span><span class="case-study__period">${escapeHtml(financeCareer.period)}</span></summary>${content.body}${casePermalink(slug, locale)}</details>`;
  }
  if (!cases && !financeCase) return '';
  return `<section class="case-study-deep-dives" id="case-studies" aria-labelledby="case-study-heading"><h2 id="case-study-heading" class="case-study-deep-dives__title">${labels.title}</h2><div class="case-study-list">${cases}${financeCase}</div></section>`;
}

/** @param {string} locale */
function renderFeaturedCaseLinks(locale) {
  const lang = locale === 'en' || locale === 'ja' ? locale : 'ko';
  const links = CASE_STUDIES.filter((item) => item.featuredLabels)
    .reverse()
    .map(
      (item) =>
        `<a href="#case-${escapeHtml(item.id)}" data-case-link="${escapeHtml(item.id)}">${escapeHtml(item.featuredLabels?.[lang] || '')}</a>`
    )
    .join('');
  return `<nav class="career-case-links" aria-label="${COPY[lang].featuredTitle}">${links}</nav>`;
}

module.exports = { generateCaseStudies, renderCareerCaseLinks, renderFeaturedCaseLinks };
