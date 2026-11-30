/**
 * Unit tests for apps/portfolio/lib/cards.js
 *
 * Updated to match current cards.js HTML output structure:
 * - Resume cards: resume-item card, resume-title, resume-period, resume-tags, tag spans
 * - Project cards: project-item project-card card, project-title, project-link-title with ↗ arrow, project-tech
 */

const {
  generateResumeCards,
  generateProjectCards,
} = require('../../../../apps/portfolio/lib/cards');
const { generateContactGrid } = require('../../../../apps/portfolio/lib/cards/layout');
const { TEMPLATE_CACHE } = require('../../../../apps/portfolio/lib/config');
const { ownerIdentity } = require('../../../helpers/owner-data');

describe('Cards Module', () => {
  // Reset cache before each test
  beforeEach(() => {
    TEMPLATE_CACHE.dataHash = null;
    TEMPLATE_CACHE.resumeCardsHtml = null;
    TEMPLATE_CACHE.projectCardsHtml = null;
    // Suppress console.log during tests
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    console.log.mockRestore();
  });

  describe('generateResumeCards', () => {
    const validResumeData = [
      {
        title: 'Test Resume',
        period: '2024-01 ~ Present',
        description: 'Test description',
        stats: ['Stat1', 'Stat2'],
      },
    ];

    test('should generate HTML for resume card', () => {
      const html = generateResumeCards(validResumeData, 'testhash');

      expect(html).toContain('resume-item card');
      expect(html).toContain('resume-title');
      expect(html).toContain('Test Resume');
      expect(html).toContain('Test description');
    });

    test('should include period in header', () => {
      const html = generateResumeCards(validResumeData, 'testhash');

      expect(html).toContain('resume-period');
      expect(html).toContain('2024-01 ~ Present');
    });

    test('should include stats as tags', () => {
      const html = generateResumeCards(validResumeData, 'testhash');

      expect(html).toContain('Stat1');
      expect(html).toContain('Stat2');
      expect(html).toContain('resume-tags');
      expect(html).toContain('class="tag"');
    });

    test('should render role as an impact line when present', () => {
      const roleData = [
        {
          title: 'Gaonnuri',
          role: '증권거래소 고가용성 보안 아키텍처 설계 및 FSC 본인가 대응 담당',
          period: '2024-03 ~ 2025-02',
          description: 'desc',
          stats: ['아키텍처'],
        },
      ];
      const html = generateResumeCards(roleData, 'role-hash');
      expect(html).toContain('resume-role');
      expect(html).toContain('증권거래소 고가용성 보안 아키텍처 설계 및 FSC 본인가 대응 담당');
    });

    test('should not render role line when role is empty', () => {
      const noRoleData = [
        {
          title: 'NoRole',
          role: '',
          period: '2024',
          description: 'desc',
          stats: [],
        },
      ];
      const html = generateResumeCards(noRoleData, 'no-role-hash');
      expect(html).not.toContain('resume-role');
    });

    test('should not render tags section when stats are empty', () => {
      const noStatsData = [
        {
          title: 'No Stats Resume',
          period: '2024',
          description: 'No stats here',
          stats: [],
        },
      ];

      const html = generateResumeCards(noStatsData, 'no-stats-hash');

      expect(html).not.toContain('resume-tags');
    });

    test('should render correct list item structure', () => {
      const html = generateResumeCards(validResumeData, 'testhash');

      expect(html).toContain('<li class="resume-item card">');
      expect(html).toContain('<div class="resume-header">');
      expect(html).toContain('<h3 class="resume-title">');
      expect(html).toContain('<p class="resume-description">');
    });

    test('should convert newlines to br tags in description', () => {
      const dataWithNewlines = [
        {
          title: 'Newline Test',
          period: '2024',
          description: 'Line 1\nLine 2',
          stats: [],
        },
      ];

      const html = generateResumeCards(dataWithNewlines, 'newline-hash');

      expect(html).toContain('Line 1<br>Line 2');
    });

    test('should use cache on repeated calls with same hash', () => {
      const hash = 'cache-test-hash';

      // First call - generates HTML
      const html1 = generateResumeCards(validResumeData, hash);

      // Manually set cache (simulating the caching behavior)
      TEMPLATE_CACHE.dataHash = hash;

      // Second call - should use cache
      const html2 = generateResumeCards(validResumeData, hash);

      expect(html1).toBe(html2);
    });

    test('should generate multiple cards', () => {
      const multipleData = [
        {
          title: 'Resume 1',
          period: '2024',
          description: 'Desc 1',
          stats: [],
        },
        {
          title: 'Resume 2',
          period: '2023',
          description: 'Desc 2',
          stats: [],
        },
      ];

      const html = generateResumeCards(multipleData, 'multi-hash');

      expect(html).toContain('Resume 1');
      expect(html).toContain('Resume 2');
      expect((html.match(/resume-item card/g) || []).length).toBeGreaterThanOrEqual(2);
    });

    test('should escape HTML in title and description', () => {
      const xssData = [
        {
          title: '<script>alert("xss")</script>',
          period: '2024',
          description: 'Safe <b>content</b>',
          stats: ['<img onerror=alert(1)>'],
        },
      ];

      const html = generateResumeCards(xssData, 'xss-hash');

      expect(html).not.toContain('<script>');
      expect(html).toContain('&lt;script&gt;');
    });
  });

  describe('generateContactGrid', () => {
    test('should render the secondary GitHub bot profile when present', () => {
      const html = generateContactGrid({
        email: 'applicant@example.com',
        github: 'https://github.com/example-user',
        githubBot: 'https://github.com/example-user/example-bot',
        linkedin: 'https://linkedin.com/in/example-user',
        website: 'https://resume.example.com',
      });

      expect(html).toContain('https://github.com/example-user/example-bot');
      expect(html).toContain('GitHub Bot');
      expect(html).toContain('aria-label="GitHub Bot example-bot (새 탭에서 열림)"');
    });

    test.each([
      ['ko', '이메일', ' (새 탭에서 열림)'],
      ['en', 'Email', ' (opens in new tab)'],
      ['ja', 'メール', '（新しいタブで開きます）'],
    ])(
      'renders localized contact links and a visible plain email for %s',
      (locale, emailLabel, newTab) => {
        const html = generateContactGrid(
          {
            email: 'mailto:applicant@example.com?subject=Hello',
            github: 'https://github.com/example-user',
            githubBot: 'https://github.com/example-user/example-bot',
            linkedin: 'https://linkedin.com/in/example-user',
            website: 'https://resume.example.com',
          },
          locale
        );

        for (const [name, handle] of [
          ['GitHub', 'example-user'],
          ['GitHub Bot', 'example-bot'],
          ['LinkedIn', 'example-user'],
        ]) {
          expect(html).toContain(`aria-label="${name} ${handle}${newTab}"`);
          expect(html).toContain(
            `<span class="contact-item__label">${name}</span> <span class="contact-item__value">${handle}</span>`
          );
        }
        expect(html).toContain(`<span class="contact-item__label">${emailLabel}</span>`);
        expect(html).toContain('<span class="contact-item__value">applicant@example.com</span>');
        expect(html).toContain('href="mailto:applicant@example.com"');
        expect(html).toContain('data-contact-email="applicant@example.com"');
        expect(html).not.toContain('subject=');
        expect(html).not.toContain('Website');
        expect(html).not.toContain('https://resume.example.com');
      }
    );
  });

  describe('generateProjectCards', () => {
    const validProjectData = [
      {
        title: 'Test Project',
        tech: 'Node.js, React',
        description: 'A test project',
        liveUrl: 'https://example.com',
        repoUrl: 'https://github.com/test',
      },
    ];

    test('should generate HTML for project card', () => {
      const html = generateProjectCards(validProjectData, 'testhash');

      expect(html).toContain('project-item project-card card');
      expect(html).toContain('project-title');
      expect(html).toContain('Test Project');
      expect(html).toContain('Node.js, React');
      expect(html).toContain('A test project');
    });

    test('should include link with arrow when liveUrl exists', () => {
      const html = generateProjectCards(validProjectData, 'testhash');

      expect(html).toContain('href="https://example.com"');
      expect(html).toContain('project-link-title');
      expect(html).toContain('<span class="arrow">↗</span>');
    });

    test('should set external link attributes', () => {
      const html = generateProjectCards(validProjectData, 'testhash');

      expect(html).toContain('target="_blank"');
      expect(html).toContain('rel="noopener noreferrer"');
    });

    test('should use repoUrl when liveUrl is not available', () => {
      const repoOnlyProject = [
        {
          title: 'Repo Only',
          tech: 'Python',
          description: 'Repo only project',
          repoUrl: 'https://github.com/test/repo',
        },
      ];

      const html = generateProjectCards(repoOnlyProject, 'repo-only-hash');

      expect(html).toContain('href="https://github.com/test/repo"');
      expect(html).toContain('project-link-title');
    });

    test('should render as plain text when no link exists', () => {
      const noLinkProject = [
        {
          title: 'No Link Project',
          tech: 'Bash',
          description: 'No URLs',
        },
      ];

      const html = generateProjectCards(noLinkProject, 'no-link-hash');

      expect(html).toContain('<span class="project-title-text">');
      expect(html).not.toContain('<span class="arrow">');
      expect(html).not.toContain('<a ');
    });

    test('should include aria-label for accessibility', () => {
      const html = generateProjectCards(validProjectData, 'testhash');

      expect(html).toContain('aria-label="View Test Project project (opens in new tab)"');
    });

    test('should render project-tech section', () => {
      const html = generateProjectCards(validProjectData, 'testhash');

      expect(html).toContain('<div class="project-tech">');
      expect(html).toContain('Node.js, React');
    });

    test('should use empty data-tech attribute when tech is null, undefined, or empty', () => {
      const projectData = [
        {
          title: 'Null Tech',
          tech: null,
          description: 'null tech project',
          liveUrl: 'https://example.com/null',
        },
        {
          title: 'Undefined Tech',
          description: 'undefined tech project',
          liveUrl: 'https://example.com/undefined',
        },
        {
          title: 'Empty Tech',
          tech: '',
          description: 'empty tech project',
          liveUrl: 'https://example.com/empty',
        },
      ];

      const html = generateProjectCards(projectData, 'empty-data-tech-hash');

      expect((html.match(/data-tech=""/g) || []).length).toBe(3);
    });

    test('should use cache on repeated calls with same hash', () => {
      const hash = 'project-cache-hash';

      // First call
      const html1 = generateProjectCards(validProjectData, hash);

      // Set cache
      TEMPLATE_CACHE.dataHash = hash;

      // Second call
      const html2 = generateProjectCards(validProjectData, hash);

      expect(html1).toBe(html2);
    });

    test('should generate multiple project cards', () => {
      const multipleProjects = [
        {
          title: 'Project 1',
          tech: 'Tech 1',
          description: 'Desc 1',
          liveUrl: 'a',
          repoUrl: 'b',
        },
        {
          title: 'Project 2',
          tech: 'Tech 2',
          description: 'Desc 2',
          liveUrl: 'c',
          repoUrl: 'd',
        },
      ];

      const html = generateProjectCards(multipleProjects, 'multi-project-hash');

      expect(html).toContain('Project 1');
      expect(html).toContain('Project 2');
      expect((html.match(/project-item project-card card/g) || []).length).toBeGreaterThanOrEqual(
        2
      );
    });

    test('should not render optional sections when not provided', () => {
      const minimalProject = [
        {
          title: 'Minimal Project',
          tech: 'Node.js',
          description: 'A minimal project',
          liveUrl: 'https://example.com',
          repoUrl: 'https://github.com/test',
        },
      ];

      const html = generateProjectCards(minimalProject, 'minimal-hash');

      expect(html).not.toContain('project-tagline');
      expect(html).not.toContain('project-metrics');
      expect(html).not.toContain('project-skills');
      expect(html).not.toContain('project-impact');
    });

    test('should handle empty metrics object', () => {
      const projectWithEmptyMetrics = [
        {
          title: 'Empty Metrics Project',
          tech: 'Node.js',
          description: 'A project with empty metrics',
          metrics: {},
          liveUrl: 'https://example.com',
          repoUrl: 'https://github.com/test',
        },
      ];

      const html = generateProjectCards(projectWithEmptyMetrics, 'empty-metrics-hash');

      expect(html).not.toContain('project-metrics');
    });

    test('should handle empty skills array', () => {
      const projectWithEmptySkills = [
        {
          title: 'Empty Skills Project',
          tech: 'Node.js',
          description: 'A project with empty skills',
          related_skills: [],
          liveUrl: 'https://example.com',
          repoUrl: 'https://github.com/test',
        },
      ];

      const html = generateProjectCards(projectWithEmptySkills, 'empty-skills-hash');

      expect(html).not.toContain('project-skills');
    });

    test('should escape HTML in project data', () => {
      const xssProject = [
        {
          title: '<img src=x onerror=alert(1)>',
          tech: '<script>evil</script>',
          description: 'Normal description',
          liveUrl: 'https://example.com',
        },
      ];

      const html = generateProjectCards(xssProject, 'xss-project-hash');

      expect(html).not.toContain('<img src=x');
      expect(html).not.toContain('<script>evil');
      expect(html).toContain('&lt;img');
      expect(html).toContain('&lt;script&gt;');
    });
  });

  describe('generateCertificationCards', () => {
    const { generateCertificationCards } = require('../../../../apps/portfolio/lib/cards');

    test('should return empty string for null certData', () => {
      expect(generateCertificationCards(null, 'hash')).toBe('');
    });

    test('should return empty string for empty array', () => {
      expect(generateCertificationCards([], 'hash')).toBe('');
    });

    test('should generate card without status tag (and no expiry shown) for active cert', () => {
      const certData = [
        {
          name: 'AWS Solutions Architect',
          issuer: 'Amazon',
          date: '2024-01',
          status: 'active',
          expirationDate: '2027-01',
        },
      ];
      const html = generateCertificationCards(certData, 'cert-hash');

      expect(html).not.toContain('cert-status');
      expect(html).not.toContain('ACQUIRED');
      expect(html).toContain('AWS Solutions Architect');
      expect(html).toContain('Amazon');
      expect(html).toContain('2024-01');
      // expiry must NOT be surfaced
      expect(html).not.toContain('2027-01');
      expect(html).not.toContain('exp ');
    });

    test('expired cert is shown as earned (no status tag and no expiry note)', () => {
      const certData = [
        { name: 'Old Cert', issuer: 'Vendor', date: '2020-01 (2023-01 만료)', status: 'expired' },
      ];
      const html = generateCertificationCards(certData, 'expired-hash');

      expect(html).not.toContain('cert-status');
      expect(html).not.toContain('ACQUIRED');
      expect(html).not.toContain('EXPIRED');
      expect(html).not.toContain('만료');
      // parenthetical expiry note stripped, acquisition date kept
      expect(html).toContain('2020-01');
    });

    test('pending cert shows IN PROGRESS', () => {
      const certData = [
        { name: 'Pending Cert', issuer: 'Vendor', date: '2025-01', status: '준비중' },
      ];
      const html = generateCertificationCards(certData, 'pending-hash');

      expect(html).toContain('cert-status--pending');
      expect(html).toContain('IN PROGRESS');
    });

    test('pending cert shows IN PROGRESS for JA 準備中 and EN Preparing (locale parity)', () => {
      // Bug: getCertificationStatus only matched KO '준비중', so a not-yet-earned
      // pending cert rendered as [ACQUIRED] on /en/ and /ja/ — falsely claiming the
      // credential. All locale pending labels must map to the pending status.
      for (const status of ['準備中', 'Preparing']) {
        const html = generateCertificationCards(
          [{ name: 'Example Pending Cert', issuer: 'Example Issuer', status }],
          `pending-${status}`
        );
        expect(html).toContain('cert-status--pending');
        expect(html).toContain('IN PROGRESS');
        expect(html).not.toContain('cert-status--active');
      }
    });

    test('pending status badges are localized per locale while earned certs omit the status tag', () => {
      const acquired = [
        { name: 'Example Cert', issuer: 'Example Issuer', date: '2020.08', status: 'active' },
      ];
      const pending = [
        { name: 'Example Pending Cert', issuer: 'Example Issuer', status: '준비중' },
      ];

      const koActive = generateCertificationCards(acquired, 'ko-a', 'ko');
      expect(koActive).not.toContain('[취득]');
      expect(koActive).not.toContain('cert-status');
      const koPending = generateCertificationCards(pending, 'ko-p', 'ko');
      expect(koPending).toContain('[준비 중]');

      const jaActive = generateCertificationCards(acquired, 'ja-a', 'ja');
      expect(jaActive).not.toContain('[取得済み]');
      expect(jaActive).not.toContain('cert-status');
      const jaPending = generateCertificationCards(pending, 'ja-p', 'ja');
      expect(jaPending).toContain('[準備中]');

      // Default (EN) omits earned badge and keeps pending badge.
      expect(generateCertificationCards(acquired, 'en-a', 'en')).not.toContain('[ACQUIRED]');
      expect(generateCertificationCards(pending, 'en-p', 'en')).toContain('[IN PROGRESS]');
    });

    test('missing status defaults to earned (no status badge)', () => {
      const certData = [{ name: 'No Status Cert', issuer: 'Vendor', date: '2025-01' }];
      const html = generateCertificationCards(certData, 'unknown-hash');

      expect(html).not.toContain('cert-status');
      expect(html).not.toContain('ACQUIRED');
    });

    test('omits date span when date missing; never shows expiration', () => {
      const certData = [{ name: 'No Date Cert', issuer: 'Vendor', status: 'active' }];
      const html = generateCertificationCards(certData, 'no-date-hash');

      expect(html).not.toContain('TBD');
      expect(html).not.toContain('N/A');
      expect(html).not.toContain('exp ');
    });

    test('should use Unknown Issuer for missing issuer', () => {
      const certData = [{ name: 'Cert', date: '2024', status: 'active' }];
      const html = generateCertificationCards(certData, 'no-issuer-hash');

      expect(html).toContain('Unknown Issuer');
    });

    test('should escape HTML in cert name and issuer', () => {
      const certData = [
        { name: '<script>xss</script>', issuer: '<b>bad</b>', date: '2024', status: 'active' },
      ];
      const html = generateCertificationCards(certData, 'xss-cert-hash');

      expect(html).toContain('&lt;script&gt;');
      expect(html).toContain('&lt;b&gt;');
    });

    test('should generate multiple certification cards', () => {
      const certData = [
        { name: 'Cert A', issuer: 'Org A', date: '2024', status: 'active' },
        { name: 'Cert B', issuer: 'Org B', date: '2023', status: 'expired' },
      ];
      const html = generateCertificationCards(certData, 'multi-cert-hash');

      expect(html).toContain('Cert A');
      expect(html).toContain('Cert B');
    });

    test('keeps short parentheticals whole and gives long issuer translations their own row', () => {
      const html = generateCertificationCards(
        [
          {
            name: '例示資格2級（Example Level 2）',
            issuer: '例示機関 (Example Agency for Testing)',
            status: 'active',
            date: '2020-01',
          },
          { name: 'Example Specialist (EXS)', issuer: 'Example Body (EB)', status: 'active' },
        ],
        'paren-hash',
        'ja'
      );
      expect(html).toContain('例示資格2級<span class="cert-paren">（Example Level 2）</span>');
      expect(html).toContain('<li class="cert-item cert-item--issuer-alt">');
      expect(html).toContain('<span class="cert-issuer">例示機関</span>');
      expect(html).toContain(
        '<span class="cert-issuer-alt" lang="en">(Example Agency for Testing)</span>'
      );
      expect(html).toContain('Example Body <span class="cert-paren">(EB)</span>');
    });
  });

  describe('generateSkillsList', () => {
    const { generateSkillsList } = require('../../../../apps/portfolio/lib/cards');

    beforeEach(() => {
      TEMPLATE_CACHE.skillsHtml = null;
      TEMPLATE_CACHE.dataHash = null;
    });

    test('should generate skills for array format', () => {
      const skillsData = {
        programming: ['JavaScript', 'Python', 'Go', 'Rust', 'TypeScript'],
      };
      const html = generateSkillsList(skillsData, 'skills-hash');

      expect(html).toContain('JavaScript');
      expect(html).toContain('Python');
      expect(html).toContain('Go');
      expect(html).toContain('Rust');
    });

    test('should generate skills for object format with items', () => {
      const skillsData = {
        cloud: {
          title: 'Cloud Services',
          items: [
            { name: 'AWS', proficiency: 90 },
            { name: 'GCP', proficiency: 80 },
          ],
        },
      };
      const html = generateSkillsList(skillsData, 'obj-skills-hash');

      expect(html).toContain('Cloud Services');
      expect(html).toContain('AWS');
      expect(html).toContain('GCP');
      expect(html).not.toContain('AWS[90]');
    });

    test('should skip categories not in categoryOrder', () => {
      const skillsData = {
        unknowncategory: ['Tool1', 'Tool2'],
      };
      const html = generateSkillsList(skillsData, 'unknown-cat-hash');

      expect(html).not.toContain('Tool1');
    });

    test('should skip missing categories gracefully', () => {
      const skillsData = {
        observability: ['Prometheus', 'Grafana'],
      };
      const html = generateSkillsList(skillsData, 'sparse-hash');

      expect(html).toContain('Prometheus');
      expect(html).toContain('Grafana');
    });

    test('should render skill items inline (no proficiency bar)', () => {
      const skillsData = {
        devops: {
          items: [
            { name: 'Docker', proficiency: 100 },
            { name: 'Terraform', proficiency: 80 },
          ],
        },
      };
      const html = generateSkillsList(skillsData, 'bar-hash');

      expect(html).toContain('Docker');
      expect(html).toContain('Terraform');
      expect(html).toContain('htop-row');
    });

    test('should use cache on repeated calls with same hash', () => {
      const skillsData = { database: ['PostgreSQL'] };
      const hash = 'skills-cache-hash';
      const html1 = generateSkillsList(skillsData, hash);
      TEMPLATE_CACHE.dataHash = hash;
      const html2 = generateSkillsList(skillsData, hash);

      expect(html1).toBe(html2);
    });

    test('should render all skill items without slicing', () => {
      const skillsData = {
        automation: ['A', 'B', 'C', 'D', 'E', 'F'],
      };
      const html = generateSkillsList(skillsData, 'slice-hash');

      expect(html).toContain('A');
      expect(html).toContain('D');
      expect(html).toContain('E');
      expect(html).toContain('F');
    });

    test('should handle mixed string and object items', () => {
      const skillsData = {
        security: {
          items: ['Vault', { name: 'mTLS', proficiency: 85 }],
        },
      };
      const html = generateSkillsList(skillsData, 'mixed-hash');

      expect(html).toContain('Vault');
      expect(html).toContain('mTLS');
    });

    test('should use key as label when title not provided', () => {
      const skillsData = {
        compliance: ['SOC2'],
      };
      const html = generateSkillsList(skillsData, 'no-title-hash');

      expect(html).toContain('compliance');
    });
  });

  describe('generateHeroContent', () => {
    const { generateHeroContent } = require('../../../../apps/portfolio/lib/cards');

    test('should generate hero with titleEn and subtitle', () => {
      const heroData = {
        titleEn: 'John Doe',
        subtitle: 'Full Stack Developer',
      };
      const html = generateHeroContent(heroData);

      expect(html).toContain('hero-name');
      expect(html).toContain('John Doe');
      expect(html).toContain('hero-subtitle');
      expect(html).toContain('Full Stack Developer');
    });

    test('should include the contact email from the resume data', () => {
      const heroData = { titleEn: 'Test', subtitle: 'Dev' };
      const html = generateHeroContent(heroData);
      const { email } = ownerIdentity('ko');

      expect(email).toBeTruthy();
      expect(html).toContain(email);
      expect(html).toContain(`mailto:${email}`);
    });

    test('should include aria-label for email', () => {
      const heroData = { titleEn: 'Test', subtitle: 'Dev' };
      const html = generateHeroContent(heroData);

      expect(html).toContain('aria-label');
    });
  });

  describe('generateResumeDescription', () => {
    const { generateResumeDescription } = require('../../../../apps/portfolio/lib/cards');

    test('should return empty string', () => {
      expect(generateResumeDescription()).toBe('');
    });
  });

  describe('generateInfrastructureCards', () => {
    const { generateInfrastructureCards } = require('../../../../apps/portfolio/lib/cards');

    test('should return empty string for null infraData', () => {
      expect(generateInfrastructureCards(null, 'hash')).toBe('');
    });

    test('should return empty string for empty array', () => {
      expect(generateInfrastructureCards([], 'hash')).toBe('');
    });

    test('should generate card with running status', () => {
      const infraData = [
        { title: 'API Server', icon: '🖥', status: 'running', url: 'https://api.example.com' },
      ];
      const html = generateInfrastructureCards(infraData, 'infra-hash');

      expect(html).toContain('infra-status--running');
      expect(html).toContain('RUNNING');
      expect(html).toContain('API Server');
      expect(html).toContain('https://api.example.com');
    });

    test('should generate card with stopped status', () => {
      const infraData = [{ title: 'Old Service', icon: '⚡', status: 'stopped' }];
      const html = generateInfrastructureCards(infraData, 'stopped-hash');

      expect(html).toContain('infra-status--stopped');
      expect(html).toContain('STOPPED');
    });

    test('should render link when URL provided', () => {
      const infraData = [
        { title: 'Service', icon: '🔧', status: 'running', url: 'https://example.com' },
      ];
      const html = generateInfrastructureCards(infraData, 'url-hash');

      expect(html).toContain('<a');
      expect(html).toContain('href="https://example.com"');
      expect(html).toContain('aria-label');
    });

    test('should render span when no URL', () => {
      const infraData = [{ title: 'Local Service', icon: '📦', status: 'running' }];
      const html = generateInfrastructureCards(infraData, 'no-url-hash');

      expect(html).toContain('<span');
    });

    test('should generate multiple infrastructure cards', () => {
      const infraData = [
        { title: 'Service A', icon: '🅰', status: 'running' },
        { title: 'Service B', icon: '🅱', status: 'stopped' },
      ];
      const html = generateInfrastructureCards(infraData, 'multi-infra-hash');

      expect(html).toContain('Service A');
      expect(html).toContain('Service B');
    });
  });

  describe('generateContactGrid', () => {
    const { generateContactGrid } = require('../../../../apps/portfolio/lib/cards');

    test('should generate github link', () => {
      const contactData = { github: 'https://github.com/testuser' };
      const html = generateContactGrid(contactData);

      expect(html).toContain('href="https://github.com/testuser"');
      expect(html).toContain('target="_blank"');
      expect(html).toContain('aria-label');
    });

    test('should generate linkedin link', () => {
      const contactData = { linkedin: 'https://linkedin.com/in/testuser' };
      const html = generateContactGrid(contactData);

      expect(html).toContain('href="https://linkedin.com/in/testuser"');
      expect(html).toContain('target="_blank"');
    });

    test.each([undefined, '', 'not a URL', 'http://[invalid'])(
      'should omit LinkedIn link when its URL is absent or invalid (%s)',
      (linkedin) => {
        const html = generateContactGrid({
          github: 'https://github.com/example-user',
          linkedin,
        });

        expect(html).not.toContain('href=""');
        expect(html).not.toContain('LinkedIn');
      }
    );

    test('should generate email link with mailto', () => {
      const contactData = { email: 'test@example.com' };
      const html = generateContactGrid(contactData);

      expect(html).toContain('href="mailto:test@example.com"');
    });

    test('email link exposes copy-to-clipboard affordance while keeping mailto fallback', () => {
      // Progressive enhancement: JS copies the address, but the anchor stays a
      // working mailto so no-JS / failed-JS visitors still reach the inbox.
      const contactData = { email: 'test@example.com' };
      const html = generateContactGrid(contactData);
      expect(html).toContain('href="mailto:test@example.com"');
      expect(html).toContain('data-contact-email="test@example.com"');
    });

    test('contact grid includes an aria-live status region for copy feedback', () => {
      const html = generateContactGrid({ email: 'test@example.com' });
      expect(html).toMatch(
        /role="status"[^>]*aria-live="polite"|aria-live="polite"[^>]*role="status"/
      );
      expect(html).toContain('contact-copy-status');
    });

    test('should omit the redundant website link', () => {
      const contactData = { website: 'https://example.com' };
      const html = generateContactGrid(contactData);

      expect(html).not.toContain('href="https://example.com"');
      expect(html).not.toContain('Website');
    });

    test('should render contact items as plain anchors (no list roles)', () => {
      const contactData = { github: 'https://github.com/test' };
      const html = generateContactGrid(contactData);
      // contact-grid is a <nav> of anchors, not a list, so anchors must NOT
      // carry list/listitem roles or <li> wrappers (avoids axe aria-required-parent).
      expect(html).toContain('class="contact-item"');
      expect(html).not.toContain('role="listitem"');
      expect(html).not.toContain('<li');
    });

    test('external contact links should announce they open in a new tab', () => {
      const contactData = {
        github: 'https://github.com/test',
        email: 'test@example.com',
      };
      const html = generateContactGrid(contactData, 'en');
      // target="_blank" links need an aria-label indicating a new tab opens.
      expect(html).toContain('GitHub test (opens in new tab)');
      // The email is named by its visible label and selectable address.
      expect(html).toContain('<span class="contact-item__label">Email</span>');
      expect(html).toContain('<span class="contact-item__value">test@example.com</span>');
      expect(html).not.toContain('Email (opens in new tab)');
    });

    test('should generate all contact links when all provided', () => {
      const contactData = {
        github: 'https://github.com/test',
        linkedin: 'https://linkedin.com/in/test',
        email: 'test@example.com',
        website: 'https://example.com',
      };
      const html = generateContactGrid(contactData);

      expect(html).toContain('github.com/test');
      expect(html).toContain('linkedin.com/in/test');
      expect(html).toContain('mailto:test@example.com');
      expect(html).not.toContain('href="https://example.com"');
    });

    test.each([
      ['https://www.linkedin.com/in/%ED%99%8D%EA%B8%B8%EB%8F%99/', '홍길동'],
      ['https://www.linkedin.com/in/broken-%E0%A4%A/', 'broken-%E0%A4%A'],
    ])('shows the LinkedIn handle of %s as %s', (linkedin, handle) => {
      const html = generateContactGrid({ github: 'https://github.com/test', linkedin });

      expect(html).toContain(`href="${linkedin}"`);
      expect(html).toContain(`<span class="contact-item__value">${handle}</span>`);
    });

    test('hides an auto-generated LinkedIn slug but keeps the link', () => {
      const linkedin = 'https://www.linkedin.com/in/%ED%99%8D-%EA%B8%B8%EB%8F%99-0a1b2c3d/';
      const html = generateContactGrid({ github: 'https://github.com/test', linkedin });

      expect(html).toContain(`href="${linkedin}"`);
      expect(html).toContain('aria-label="LinkedIn (새 탭에서 열림)"');
      expect(html).toContain('<span class="contact-item__value">linkedin.com/in</span>');
      expect(html).not.toContain('0a1b2c3d</span>');
    });

    test.each([
      ['ko', '블로그', ' (새 탭에서 열림)'],
      ['en', 'Blog', ' (opens in new tab)'],
      ['ja', 'ブログ', '（新しいタブで開きます）'],
    ])(
      'renders localized blog link for %s with hostname fallback on root URL',
      (locale, blogLabel, newTab) => {
        const html = generateContactGrid(
          {
            github: 'https://github.com/test',
            blog: 'https://blog.example.com',
            email: 'test@example.com',
          },
          locale
        );

        expect(html).toContain('href="https://blog.example.com"');
        expect(html).toContain(`aria-label="${blogLabel} blog.example.com${newTab}"`);
        expect(html).toContain(
          `<span class="contact-item__label">${blogLabel}</span> <span class="contact-item__value">blog.example.com</span>`
        );
      }
    );

    test('renders path handle when blog URL includes a path segment', () => {
      const html = generateContactGrid({
        github: 'https://github.com/test',
        blog: 'https://blog.example.com/@writer',
      });

      expect(html).toContain('href="https://blog.example.com/@writer"');
      expect(html).toContain('aria-label="블로그 @writer (새 탭에서 열림)"');
      expect(html).toContain('<span class="contact-item__value">@writer</span>');
    });

    test.each([undefined, '', 'not a URL', 'javascript:alert(1)'])(
      'omits blog link when URL is absent, invalid, or non-http(s) (%s)',
      (blog) => {
        const html = generateContactGrid({
          github: 'https://github.com/test',
          blog,
        });

        expect(html).not.toContain('블로그');
        expect(html).not.toContain('javascript:');
      }
    );
  });

  describe('generateProjectCards - activity metadata branches', () => {
    test.each([
      ['ko', '프로젝트 설명입니다.', '현재', '공개 중', '진행 중', '완료'],
      ['ja', 'プロジェクトの説明です。', '現在', '公開中', '進行中', '完了'],
      ['en', 'Project description.', 'Present', 'LIVE', 'ACTIVE', 'COMPLETED'],
    ])(
      'localizes each status without changing badge classes for %s',
      (locale, description, end, live, active, completed) => {
        const project = {
          title: 'Example',
          tech: 'Node.js',
          description,
          period: `2025.01 ~ ${end}`,
        };
        for (const [extra, status, label] of [
          [{ demoUrl: 'https://demo.example.com' }, 'live', live],
          [{}, 'active', active],
          [{ period: '2025.01 ~ 2025.02' }, 'completed', completed],
        ]) {
          const html = generateProjectCards([{ ...project, ...extra }], `${locale}-${status}`);
          expect(html).toContain(
            `class="project-meta-badge project-meta-badge--${status}">${label}</span>`
          );
          expect(html).toContain('<div class="project-meta">');
          expect(html).not.toContain('aria-label="Project activity metadata"');
        }
      }
    );

    test.each(['demoUrl', 'liveUrl'])(
      'ignores %s when the projected project URL is the GitHub repository',
      (field) => {
        const githubUrl = 'https://github.com/example-user/example';
        for (const [repo, demo] of [
          [githubUrl, githubUrl],
          [githubUrl, `${githubUrl}/`],
          [`${githubUrl}/`, githubUrl],
        ]) {
          const html = generateProjectCards(
            [
              {
                title: 'Example',
                description: 'Repository only.',
                tech: 'Node.js',
                period: '2025.01 ~ Present',
                url: repo,
                githubUrl: repo,
                [field]: demo,
              },
            ],
            `same-url-${field}-${repo}-${demo}`
          );
          expect(html).not.toContain('project-meta-badge--live');
          expect(html).not.toContain('>Demo<');
          expect(html).toContain('project-meta-badge--active">ACTIVE</span>');
          expect(html).toContain(`href="${repo}"`);
        }
      }
    );

    test('uses a distinct live URL when the demo URL repeats the repository', () => {
      const githubUrl = 'https://github.com/example-user/example';
      const html = generateProjectCards(
        [
          {
            title: 'Example',
            description: 'Live project.',
            tech: 'Node.js',
            githubUrl,
            demoUrl: githubUrl,
            liveUrl: 'https://demo.example.com',
          },
        ],
        'distinct-live-fallback'
      );
      expect(html).toContain('project-meta-badge--live">LIVE</span>');
      expect(html).toContain('href="https://demo.example.com"');
      expect(html).toContain('>Demo<span');
    });

    test.each([
      [
        'ko',
        '프로젝트 설명입니다.',
        'Example 프로젝트 새 탭에서 열기',
        'Example GitHub 새 탭에서 열기',
        'Example 데모 새 탭에서 열기',
        'Example Dashboard 새 탭에서 열기',
      ],
      [
        'ja',
        'プロジェクトの説明です。',
        'Example プロジェクト（新しいタブで開く）',
        'Example GitHub（新しいタブで開く）',
        'Example デモ（新しいタブで開く）',
        'Example Dashboard（新しいタブで開く）',
      ],
      [
        'en',
        'Project description.',
        'View Example project (opens in new tab)',
        'Open Example GitHub repository (opens in new tab)',
        'Open Example demo (opens in new tab)',
        'Open Example Dashboard (opens in new tab)',
      ],
    ])(
      'localizes title, repository, demo and dashboard accessible names for %s',
      (locale, description, title, repo, demo, dashboard) => {
        const project = {
          title: 'Example',
          tech: 'Node.js',
          description,
          githubUrl: 'https://github.com/example-user/example',
          demoUrl: 'https://demo.example.com',
        };
        const html = generateProjectCards([project], `${locale}-link-labels`);
        for (const label of [title, repo, demo]) expect(html).toContain(`aria-label="${label}"`);
        const withDashboard = generateProjectCards(
          [
            {
              ...project,
              dashboards: [{ name: 'Dashboard', url: 'https://dashboard.example.com' }],
            },
          ],
          `${locale}-dashboard-label`
        );
        expect(withDashboard).toContain(`aria-label="${dashboard}"`);
      }
    );

    test.each([
      ['ko', '프로젝트 설명입니다.', 'jclee-bot GitHub App 새 탭에서 열기'],
      ['ja', 'プロジェクトの説明です。', 'jclee-bot GitHub App（新しいタブで開く）'],
      ['en', 'Project description.', 'Open jclee-bot GitHub App (opens in new tab)'],
    ])(
      'avoids repeating dashboard name when title already ends with it for %s',
      (locale, description, expectedLabel) => {
        const html = generateProjectCards(
          [
            {
              title: 'jclee-bot GitHub App',
              tech: 'Python',
              description,
              dashboards: [{ name: 'GitHub App', url: 'https://github.com/apps/jclee-bot' }],
            },
          ],
          `${locale}-dedup-dashboard-label`
        );
        expect(html).toContain(`aria-label="${expectedLabel}"`);
        expect(html).not.toContain('GitHub App GitHub App');
      }
    );

    test.each([
      ['ko', '프로젝트 설명입니다.', '데모'],
      ['ja', 'プロジェクトの説明です。', 'デモ'],
      ['en', 'Project description.', 'Demo'],
    ])(
      'shows a localized visible demo label inside its accessible name for %s',
      (locale, description, demo) => {
        const html = generateProjectCards(
          [
            {
              title: 'Example',
              tech: 'Node.js',
              description,
              githubUrl: 'https://github.com/example-user/example',
              demoUrl: 'https://demo.example.com',
              dashboards: [],
            },
          ],
          `${locale}-visible-label`
        );
        expect(html).toContain(`>${demo}<span`);
        const links = [...html.matchAll(/<a [^>]*aria-label="([^"]*)"[^>]*>([^<]+)<span/g)].map(
          (match) => ({ name: match[1], visible: match[2] })
        );
        expect(links.length).toBeGreaterThanOrEqual(3);
        for (const { name, visible } of links) {
          expect(name.toLowerCase()).toContain(visible.toLowerCase());
        }
      }
    );

    test('should render completed metadata for a project with a closed period', () => {
      TEMPLATE_CACHE.dataHash = null;
      TEMPLATE_CACHE.projectCardsHtml = null;
      const projectData = [
        {
          title: 'Completed Project',
          tech: 'TypeScript',
          description: 'A completed project',
          period: '2026.01 ~ 2026.04',
        },
      ];

      const html = generateProjectCards(projectData, 'completed-period-hash');

      expect(html).toContain('project-meta-badge--completed');
      expect(html).toContain('COMPLETED');
      expect(html).not.toContain('project-meta-badge--active');
      expect(html).not.toContain('ACTIVE');
    });

    test('should render a single LIVE status badge for a live project', () => {
      TEMPLATE_CACHE.dataHash = null;
      TEMPLATE_CACHE.projectCardsHtml = null;
      const projectData = [
        {
          title: 'Popular Project',
          tech: 'TypeScript',
          description: 'A popular project',
          period: '2025.01 ~ Present',
          liveUrl: 'https://example.com',
          stars: 42,
          forks: 7,
          language: 'JavaScript',
        },
      ];
      const html = generateProjectCards(projectData, 'stars-forks-lang-hash');
      expect(html).not.toContain('project-meta-badge--language');
      expect(html).not.toContain('project-meta-badge--active');
      expect(html.match(/project-meta-badge--/g)).toHaveLength(1);
      expect(html).toContain('project-meta-badge--live');
      expect(html).toContain('LIVE');
      expect(html).toContain('project-meta');
      expect(html).not.toContain('★');
      expect(html).not.toContain('⑂');
    });

    test('should ignore star counts and keep active badge when language is absent', () => {
      TEMPLATE_CACHE.dataHash = null;
      TEMPLATE_CACHE.projectCardsHtml = null;
      const projectData = [
        {
          title: 'Stars Only',
          tech: 'Go',
          description: 'Stars only project',
          period: '2025.01 ~ Present',
          stars: 100,
        },
      ];
      const html = generateProjectCards(projectData, 'stars-only-hash');
      expect(html).toContain('ACTIVE');
      expect(html).toContain('project-meta');
      expect(html).not.toContain('100');
    });

    test('should avoid rendering invalid star and fork numbers', () => {
      TEMPLATE_CACHE.dataHash = null;
      TEMPLATE_CACHE.projectCardsHtml = null;
      const projectData = [
        {
          title: 'Bad Numbers',
          tech: 'Rust',
          description: 'Invalid numbers',
          period: '2025.01 ~ Present',
          stars: NaN,
          forks: Infinity,
        },
      ];
      const html = generateProjectCards(projectData, 'nan-infinity-hash');
      expect(html).toContain('project-meta');
      expect(html).toContain('ACTIVE');
      expect(html).not.toContain('NaN');
      expect(html).not.toContain('Infinity');
    });

    test('should render language and active badges when language is present', () => {
      TEMPLATE_CACHE.dataHash = null;
      TEMPLATE_CACHE.projectCardsHtml = null;
      const projectData = [
        {
          title: 'Lang Only',
          tech: 'Python',
          description: 'Language only project',
          period: '2025.01 ~ Present',
          language: 'Python',
        },
      ];
      const html = generateProjectCards(projectData, 'lang-only-hash');
      expect(html).toContain('Python');
      expect(html).toContain('ACTIVE');
      expect(html).toContain('project-meta');
    });

    test('should render an unbracketed GitHub link and no status badge when only githubUrl exists', () => {
      TEMPLATE_CACHE.dataHash = null;
      TEMPLATE_CACHE.projectCardsHtml = null;
      const projectData = [
        {
          title: 'GitHub Only',
          tech: 'Node.js',
          description: 'Only GitHub link',
          githubUrl: 'https://github.com/test/repo',
        },
      ];
      const html = generateProjectCards(projectData, 'github-only-hash');
      expect(html).toContain('href="https://github.com/test/repo"');
      expect(html).toContain('>GitHub<span class="arrow" aria-hidden="true">↗</span></a>');
      expect(html).not.toContain('[GitHub]');
      expect(html).not.toContain('project-meta-badge');
    });

    test('should render live badge when only demoUrl exists', () => {
      TEMPLATE_CACHE.dataHash = null;
      TEMPLATE_CACHE.projectCardsHtml = null;
      const projectData = [
        {
          title: 'Demo Only',
          tech: 'React',
          description: 'Only demo link',
          demoUrl: 'https://demo.example.com',
        },
      ];
      const html = generateProjectCards(projectData, 'demo-only-hash');
      expect(html).toContain('href="https://demo.example.com"');
      expect(html).toContain('Demo');
      expect(html).toContain('project-meta-badge--live');
      expect(html).toContain('LIVE');
    });

    test('should prefer live badge when both githubUrl and demoUrl exist', () => {
      TEMPLATE_CACHE.dataHash = null;
      TEMPLATE_CACHE.projectCardsHtml = null;
      const projectData = [
        {
          title: 'Both Links',
          tech: 'Vue',
          description: 'Both links project',
          githubUrl: 'https://github.com/test/both',
          demoUrl: 'https://demo.example.com/both',
        },
      ];
      const html = generateProjectCards(projectData, 'both-links-hash');
      expect(html).toContain('GitHub');
      expect(html).toContain('Demo');
      expect(html).toContain('project-meta-badge--live');
      expect(html).not.toContain('project-meta-badge--repo');
    });
  });

  describe('generateSkillsList - edge cases', () => {
    const { generateSkillsList } = require('../../../../apps/portfolio/lib/cards');

    beforeEach(() => {
      TEMPLATE_CACHE.skillsHtml = null;
      TEMPLATE_CACHE.dataHash = null;
    });

    test('should handle skill item with no name property', () => {
      const skillsData = {
        devops: {
          items: [{ proficiency: 80 }],
        },
      };
      const html = generateSkillsList(skillsData, 'no-name-hash');
      expect(html).toContain('Unknown');
    });

    test('should handle NaN proficiency', () => {
      const skillsData = {
        devops: {
          items: [{ name: 'Docker', proficiency: NaN }],
        },
      };
      const html = generateSkillsList(skillsData, 'nan-prof-hash');
      expect(html).toContain('Docker');
    });

    test('should ignore non-finite proficiency values when computing average and handle falsy item', () => {
      const skillsData = {
        devops: {
          items: [
            null,
            { name: 'FiniteSkill', proficiency: 80 },
            { name: 'NaNSkill', proficiency: NaN },
            { name: 'StringSkill', proficiency: 'not-a-number' },
            { name: 'InfinitySkill', proficiency: Infinity },
          ],
        },
      };

      const html = generateSkillsList(skillsData, 'non-finite-prof-hash');

      expect(html).toContain('FiniteSkill');
      expect(html).toContain('NaNSkill');
      expect(html).toContain('StringSkill');
      expect(html).not.toContain('FiniteSkill[');
      expect(html).not.toContain('NaNSkill[');
      expect(html).not.toContain('StringSkill[');
    });

    test('should return empty string for empty items array in object format', () => {
      const skillsData = {
        devops: {
          items: [],
        },
      };
      const html = generateSkillsList(skillsData, 'empty-items-hash');
      // Empty items means skills.length === 0, returns ''
      expect(html).not.toContain('devops');
    });

    test('should return empty string for object format without items property', () => {
      const skillsData = {
        devops: {
          title: 'DevOps',
        },
      };

      const html = generateSkillsList(skillsData, 'missing-items-hash');
      expect(html.trim()).toBe('');
    });
  });

  describe('generateResumeCards - metrics', () => {
    test('should render metrics line with valid key-value pairs', () => {
      TEMPLATE_CACHE.dataHash = null;
      TEMPLATE_CACHE.resumeCardsHtml = null;
      const resumeData = [
        {
          title: 'Engineer',
          period: '2020-2024',
          description: 'Test',
          metrics: { uptime: '99.9%', latency: '50ms' },
        },
      ];
      const html = generateResumeCards(resumeData);
      expect(html).toContain('[METRICS]');
      expect(html).toContain('uptime=99.9%');
      expect(html).toContain('latency=50ms');
      expect(html).toContain(' | ');
    });

    test('should filter out null, undefined, and empty string values from metrics', () => {
      TEMPLATE_CACHE.dataHash = null;
      TEMPLATE_CACHE.resumeCardsHtml = null;
      const resumeData = [
        {
          title: 'Engineer',
          period: '2020-2024',
          description: 'Test',
          metrics: { valid: 'yes', empty: '', nullVal: null, undefVal: undefined },
        },
      ];
      const html = generateResumeCards(resumeData);
      expect(html).toContain('valid=yes');
      expect(html).not.toContain('empty=');
      expect(html).not.toContain('nullVal');
      expect(html).not.toContain('undefVal');
    });

    test('should filter out metrics entries with empty string key', () => {
      TEMPLATE_CACHE.dataHash = null;
      TEMPLATE_CACHE.resumeCardsHtml = null;
      const resumeData = [
        {
          title: 'Engineer',
          period: '2020-2024',
          description: 'Test',
          metrics: { '': 'should-be-hidden', validKey: '100%' },
        },
      ];
      const html = generateResumeCards(resumeData);
      expect(html).toContain('validKey=100%');
      expect(html).not.toContain('should-be-hidden');
    });

    test('should not render metrics div when metrics is not an object', () => {
      TEMPLATE_CACHE.dataHash = null;
      TEMPLATE_CACHE.resumeCardsHtml = null;
      const resumeData = [
        {
          title: 'Engineer',
          period: '2020-2024',
          description: 'Test',
          metrics: 'not-object',
        },
      ];
      const html = generateResumeCards(resumeData);
      expect(html).not.toContain('[METRICS]');
    });

    test('should not render metrics div when all metrics values are empty', () => {
      TEMPLATE_CACHE.dataHash = null;
      TEMPLATE_CACHE.resumeCardsHtml = null;
      const resumeData = [
        {
          title: 'Engineer',
          period: '2020-2024',
          description: 'Test',
          metrics: { a: null, b: '', c: undefined },
        },
      ];
      const html = generateResumeCards(resumeData);
      expect(html).not.toContain('[METRICS]');
    });
  });
});
