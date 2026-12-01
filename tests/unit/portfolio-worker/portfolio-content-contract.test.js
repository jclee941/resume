const fs = require('fs');
const path = require('path');

const {
  buildHeroContent,
  buildProjectRolePaths,
} = require('../../../apps/portfolio/lib/hero-content');
const { HERO_CONTENT } = require('../../../apps/portfolio/lib/hero-content-data');

const PORTFOLIO_DIR = path.resolve(__dirname, '../../../apps/portfolio');
// The role title is owner content: metadata and every locale's hero must agree with the pack.
const TARGET_ROLE = HERO_CONTENT.ko.role;

function readPortfolioFile(fileName) {
  return fs.readFileSync(path.join(PORTFOLIO_DIR, fileName), 'utf8');
}

function extractTagContent(html, tagPattern) {
  const match = html.match(tagPattern);
  return match ? match[1] : '';
}

function extractMetaContent(html, propertyName, propertyValue) {
  const tagMatch = html.match(
    new RegExp(`<meta\\s+${propertyName}="${propertyValue}"[\\s\\S]*?>`, 'i')
  );
  if (!tagMatch) return '';
  return extractTagContent(tagMatch[0], /content="([^"]+)"/i);
}

function countMatches(value, pattern) {
  return (value.match(pattern) || []).length;
}

function visibleText(html) {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

describe('portfolio first-screen hiring decision contract', () => {
  test('KO and EN metadata names the security and infrastructure role', () => {
    for (const fileName of ['index.html', 'index-en.html']) {
      const html = readPortfolioFile(fileName);
      const title = extractTagContent(html, /<title>([^<]+)<\/title>/i);
      const ogTitle = extractMetaContent(html, 'property', 'og:title');
      const twitterTitle = extractMetaContent(html, 'name', 'twitter:title');
      const personJobTitle = extractTagContent(html, /"jobTitle": "([^"]+)"/i);
      const namedStructuredData = Array.from(html.matchAll(/"name": "([^"]+)"/g)).map(
        ([, name]) => name
      );

      for (const metadataValue of [title, ogTitle, twitterTitle, personJobTitle]) {
        expect(metadataValue).toContain(TARGET_ROLE);
      }
      expect(namedStructuredData).toEqual(
        expect.arrayContaining([expect.stringContaining(TARGET_ROLE)])
      );
    }
  });

  test('localized hero content frames a hiring decision through value, proof, and contact/PDF', () => {
    expect(
      Object.fromEntries(
        Object.entries(HERO_CONTENT).map(([locale, content]) => [locale, content.role])
      )
    ).toEqual({
      ko: TARGET_ROLE,
      en: TARGET_ROLE,
      ja: TARGET_ROLE,
    });

    const expectations = Object.fromEntries(
      Object.entries(HERO_CONTENT).map(([locale, content]) => [
        locale,
        [
          content.availability,
          content.positioning,
          ...content.proofItems.slice(0, 2),
          content.actions[0],
          content.actions[3],
        ],
      ])
    );
    const escape = (text) => text.replace(/&/g, '&amp;').replace(/'/g, '&#39;');

    for (const [locale, requiredTerms] of Object.entries(expectations)) {
      const html = buildHeroContent(locale);
      const plainHtml = html.replace(/<wbr>/g, '');

      for (const term of requiredTerms) {
        expect(plainHtml).toContain(escape(term));
      }
      expect(html).toContain(
        locale === 'ko' ? 'href="/resume.pdf"' : `href="/resume-${locale}.pdf"`
      );
      expect(html).toMatch(/href="mailto:/);
    }
  });

  test('first-screen labels and summaries avoid dominant review-workflow language', () => {
    const ko = visibleText(buildHeroContent('ko'));
    const en = visibleText(buildHeroContent('en'));
    const ja = visibleText(buildHeroContent('ja'));

    expect(countMatches(ko, /검토/g)).toBeLessThanOrEqual(1);
    expect(countMatches(en, /\breview path\b/gi)).toBe(0);
    expect(countMatches(en, /\breview\b/gi)).toBeLessThanOrEqual(1);
    expect(countMatches(ja, /レビュー/g)).toBe(0);
    expect(ja).not.toMatch(/\b(Security Ops|Security Infra|Ops Visibility|Ops Workflow)\b/);
  });

  test('the first screen leaves project shortcuts to the projects section', () => {
    for (const locale of ['ko', 'en', 'ja']) {
      const html = buildHeroContent(locale);

      expect(html).not.toContain('hero-public-proof');
      expect(html).not.toContain('hero-review-path');
      expect(html).not.toContain('hiring-review-packet');
    }
  });

  test('role chips use visible text as the accessible name (WCAG 2.5.3 Label in Name)', () => {
    for (const locale of ['ko', 'en', 'ja']) {
      const html = buildProjectRolePaths(locale);
      const chips = html.match(/<button[^>]*class="role-chip"[^>]*>/g) || [];
      expect(chips.length).toBeGreaterThan(0);
      for (const chip of chips) {
        // No aria-label override: the accessible name must come from the
        // visible label/count/proof content so it always matches what users see.
        expect(chip).not.toContain('aria-label=');
      }
    }
  });
});
