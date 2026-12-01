const fs = require('node:fs');
const path = require('node:path');

const { TEMPLATE_CACHE } = require('../../../apps/portfolio/lib/config');
const { generateProjectCards } = require('../../../apps/portfolio/lib/cards');
const { generateContactGrid } = require('../../../apps/portfolio/lib/cards/layout');
const detectionLab = require('../../../apps/portfolio/lib/cards/lab-detection');
const { generateWebData } = require('../../../tools/scripts/utils/resume-web-data-generator');

const ROOT = path.resolve(__dirname, '../../..');
const LOCALE_FILES = ['resume_data.json', 'resume_data_en.json', 'resume_data_ja.json'];

function read(file) {
  return fs.readFileSync(path.join(ROOT, file), 'utf8');
}

describe('public portfolio hardening', () => {
  beforeEach(() => {
    TEMPLATE_CACHE.dataHash = null;
    TEMPLATE_CACHE.projectCardsHtml = null;
  });

  test.each(LOCALE_FILES)('%s exposes three featured project cards by default', (file) => {
    const data = JSON.parse(read(`packages/data/resumes/master/${file}`));
    const html = generateProjectCards(data.projects, `public-surface:${file}`);

    expect((html.match(/data-project-extra="true"/g) || []).length).toBe(data.projects.length - 3);
  });

  test.each(LOCALE_FILES)(
    '%s links the detection project to its repository, rules and lab panel',
    (file) => {
      const dir = 'packages/data/resumes/master';
      const { detectionProject } = JSON.parse(read(`${dir}/web-data-overrides.json`));
      const data = generateWebData(JSON.parse(read(`${dir}/${file}`)));
      const project = data.projects.find(({ id }) => id === detectionProject.id);
      const html = generateProjectCards([project], `detection-evidence:${file}`);
      const locale = file.includes('_en') ? 'en' : file.includes('_ja') ? 'ja' : 'ko';
      const lab = detectionLab.renderBody(locale, [project]);
      expect(lab).toContain(`href="${detectionProject.rulesUrl}"`);
      expect(lab).toMatch(/data-spl>[\s\S]+?<\/pre><p><a [^>]*href=/);
      expect([...html.matchAll(/<a href="([^"]+)"/g)].map((match) => match[1])).toEqual([
        project.githubUrl,
        detectionProject.rulesUrl,
        '#lab-detection',
      ]);
      expect(html.match(/<a href="#lab-detection"[^>]*>/)[0]).not.toContain('target=');
    }
  );

  it('omits the lab evidence link when the repository or approved file is unavailable', () => {
    const project = { title: 'Example', githubUrl: 'https://github.com/example/project' };
    for (const projects of [
      [],
      [project],
      [{ ...project, detectionRulesUrl: 'https://example.org/file' }],
    ]) {
      expect(detectionLab.renderBody('en', projects)).not.toContain('href=');
    }
  });

  test.each(LOCALE_FILES.map((file, i) => [file, ['ko', 'en', 'ja'][i]]))(
    '%s links the published evidence once beside the project repository',
    (file, locale) => {
      const dir = 'packages/data/resumes/master';
      const { projectEvidence } = JSON.parse(read(`${dir}/web-data-overrides.json`));
      const data = generateWebData(JSON.parse(read(`${dir}/${file}`)), locale);
      for (const [id, proof] of Object.entries(projectEvidence)) {
        const project = data.projects.find((p) => p.id === id);
        const html = generateProjectCards([project], `project-evidence:${file}:${id}`);
        const destinations = [...html.matchAll(/<a href="([^"]+)"/g)].map((match) => match[1]);
        expect(destinations).toContain(project.githubUrl);
        expect(destinations).toContain(proof.url);
        expect(new Set(destinations).size).toBe(destinations.length);
        expect(html).toContain(proof.labels[locale]);
      }
    }
  );

  test.each(LOCALE_FILES)(
    '%s keeps restored contact evidence out of web-data phone projection',
    (file) => {
      const data = JSON.parse(read(`packages/data/resumes/master/${file}`));
      const html = generateContactGrid(data.contact);

      expect(data.contact.github).toMatch(/^https:\/\/github\.com\/[^/]+$/);
      expect(html).toContain(data.contact.github);
      const publicData = generateWebData(data);
      expect(publicData.contact.phone).toBeUndefined();
      expect(publicData.contact.blog).toBe(data.contact.blog);
      expect(publicData.contact.availability).toBe(data.availability);
      expect(publicData.contact.locations).toEqual(data.hope?.locations);
      expect(publicData.contact).not.toHaveProperty('salary');

      const projectedWithBlog = generateWebData({
        ...data,
        contact: { ...data.contact, blog: 'https://blog.example.com', blogLabel: 'News & views' },
      });
      expect(projectedWithBlog.contact.blog).toBe('https://blog.example.com');
      const contactHtml = generateContactGrid(projectedWithBlog.contact);
      expect(contactHtml).toContain('>News &amp; views</span>');
      expect(contactHtml).toContain('aria-label="News &amp; views blog.example.com');
    }
  );

  test.each(['apps/portfolio/index.html', 'apps/portfolio/index-en.html'])(
    '%s retains the restored contact schema',
    (file) => {
      const html = read(file);
      const { github } = JSON.parse(read('packages/data/resumes/master/resume_data.json')).contact;

      // The telephone property was removed from the Person JSON-LD on purpose for privacy.
      expect(html).not.toContain('"telephone"');
      expect(html).toContain(github.replace('https://', ''));
    }
  );

  test('back-to-top control synchronizes visual and accessibility state', () => {
    const source = read('apps/portfolio/src/scripts/modules/ui.js');

    expect(source).toContain("btn.textContent = '↑'");
    expect(source).toContain("btn.setAttribute('aria-hidden', String(!visible))");
    expect(source).toContain('btn.tabIndex = visible ? 0 : -1');
  });
});
