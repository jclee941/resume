const audit = require('../../../apps/portfolio/lib/cards/lab-audit');
const { AUDIT_CASE } = require('../../../apps/portfolio/lib/hero-content-data');

describe.each(['ko', 'en', 'ja'])('audit evidence review in %s', (locale) => {
  test('renders comparison records and native disclosure choices without a script dependency', () => {
    const html = audit.renderBody(locale);
    expect([...html.matchAll(/<dt>[^<]+<\/dt><dd>[^<]+<\/dd>/g)]).toHaveLength(3);
    const choices = [
      ...html.matchAll(/<details><summary>([^<]+)<\/summary><p>([^<]+)<\/p><\/details>/g),
    ];
    expect(choices).toHaveLength(3);
    expect(new Set(choices.map(([, label]) => label)).size).toBe(3);
    expect(html).not.toMatch(/\s(?:hidden|disabled|onclick)=?|<script\b/);
    expect(html).toContain('aria-labelledby="lab-audit-question"');
    expect(html).toContain('id="lab-audit-question"');
  });

  test('links to the canonical audit career rather than embedding employer configuration', () => {
    expect(audit.renderBody(locale)).toContain(
      `href="#career-${encodeURIComponent(AUDIT_CASE.careerId)}"`
    );
  });
});

test('omits the career link when the content pack has no audit career mapping', () => {
  jest.isolateModules(() => {
    jest.doMock('../../../apps/portfolio/lib/hero-content-data', () => ({}));
    const standalone = require('../../../apps/portfolio/lib/cards/lab-audit');
    expect(standalone.renderBody('en')).not.toContain('href=');
  });
  jest.dontMock('../../../apps/portfolio/lib/hero-content-data');
});
