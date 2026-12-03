'use strict';

const { generateProfileBento } = require('../../../../../apps/portfolio/lib/cards/profile');

describe('cards/profile generateProfileBento', () => {
  const full = {
    education: {
      school: '예시대학교',
      major: '예시학과',
      status: '재학중',
      startDate: '2024.03',
    },
    languages: [
      { name: 'Korean', level: 'Native' },
      { name: 'English', level: 'Working proficiency' },
    ],
    awards: [{ name: '예시 공모전 우수상', organization: '예시대학교', year: '2026' }],
    ossContributions: [{ name: 'example-project', url: 'https://github.com/example-user/example' }],
    military: { status: '예시복무', period: '2000.01 - 2001.12' },
  };

  it('returns empty string for empty/invalid input', () => {
    expect(generateProfileBento(null)).toBe('');
    expect(generateProfileBento({})).toBe('');
  });

  it('renders all five cards with localized KO labels by default', () => {
    const html = generateProfileBento(full);
    expect(html).toContain('profile-bento');
    ['학력', '어학', '수상', '오픈소스', '병역'].forEach((label) => {
      expect(html).toContain(`profile-card__label">${label}<`);
    });
    // Terminal-style '>' prefixes are gone from reader-facing labels.
    expect(html).not.toContain('&gt;');
  });

  it('renders localized EN and JA labels', () => {
    const en = generateProfileBento(full, 'en');
    ['Education', 'Languages', 'Awards', 'Open source', 'Military service'].forEach((label) => {
      expect(en).toContain(`profile-card__label">${label}<`);
    });
    const ja = generateProfileBento(full, 'ja');
    ['学歴', '語学', '受賞', 'オープンソース', '兵役'].forEach((label) => {
      expect(ja).toContain(`profile-card__label">${label}<`);
    });
  });

  it('includes real SSoT values', () => {
    const html = generateProfileBento(full, 'en');
    expect(html).toContain(full.education.school);
    expect(html).toContain(full.languages[0].name);
    expect(html).toContain(full.awards[0].name);
    expect(html).toContain(full.ossContributions[0].name);
    expect(html).toContain(full.military.status);
  });

  it('shows the expected graduation month after the start month', () => {
    const html = generateProfileBento({
      education: {
        school: '예시대학교',
        status: '졸업 예정',
        startDate: '2024.03',
        endDate: '2027.02',
      },
    });
    expect(html).toContain(
      '<span class="profile-card__status">(졸업 예정)</span> 2024.03 ~ 2027.02'
    );
  });

  it('shows the school type before the graduation status', () => {
    const html = generateProfileBento({
      education: { school: '예시대학교', schoolType: '4년제', status: '졸업 예정' },
    });
    expect(html).toContain('<span class="profile-card__status">(4년제 · 졸업 예정)</span>');
  });

  it.each([
    [
      'ko',
      '한국어',
      '영어',
      '모국어',
      '업무 수준 <span class="profile-card__status">(기술 문서 읽기·쓰기)</span>',
    ],
    [
      'ja',
      '韓国語',
      '英語',
      'ネイティブ',
      'ビジネスレベル<span class="profile-card__status">（技術文書の読み書き）</span>',
    ],
    [
      'en',
      'Korean',
      'English',
      'Native',
      'Working proficiency <span class="profile-card__status">(technical reading &amp; writing)</span>',
    ],
  ])(
    'localizes language values at render time for %s',
    (locale, korean, english, native, level) => {
      const languages = [
        { name: 'Korean', level: 'Native' },
        { name: 'English', level: 'Working proficiency (technical reading & writing)' },
        { name: 'Example language', level: 'Example level' },
        { name: 'toString' },
      ];
      const original = JSON.stringify(languages);
      const html = generateProfileBento({ languages }, locale);

      expect(html).toContain(
        `${korean} <span class="profile-card__muted">${native}</span><br>${english} <span class="profile-card__muted">${level}</span><br>`
      );
      expect(html).toContain(
        'Example language <span class="profile-card__muted">Example level</span>'
      );
      expect(html).toContain('toString <span class="profile-card__muted"></span>');
      expect(JSON.stringify(languages)).toBe(original);
    }
  );

  it.each([
    ['ko', ' (졸업 예정)'],
    ['en', ' (Expected Graduation)'],
    ['ja', '（卒業見込み）'],
  ])('keeps the full education status inside one span for %s', (locale, expected) => {
    const status = expected.replace(/^ ?[(（]|[)）]$/g, '');
    const html = generateProfileBento({ education: { school: 'Example', status } }, locale);
    const wrapped = expected.startsWith(' ')
      ? ` <span class="profile-card__status">${expected.slice(1)}</span>`
      : `<span class="profile-card__status">${expected}</span>`;
    expect(html).toContain(wrapped);
  });

  it('leaves the profile photo to the hero portrait card', () => {
    const html = generateProfileBento({ ...full, hero: { title: '예시 이름' } }, 'ko');

    expect(html).not.toContain('<img');
    expect(html).not.toContain('profile-card--photo');
  });

  it('links an award only when its project appears in the public list', () => {
    const html = generateProfileBento({
      awards: [
        { name: 'Design prize', projectId: 'published' },
        { name: 'Team award', projectId: 'private' },
      ],
      projects: [{ id: 'published', title: 'Field study' }],
    });
    expect(html).toContain('href="#project-published"');
    expect(html).not.toContain('#project-private');
    expect(html).toContain('Team award');
  });

  it('lets Japanese award names break only where kanji meet katakana', () => {
    const html = generateProfileBento(
      {
        awards: [{ name: '2026 全国ロボットコンテスト優秀賞', organization: '例示大学' }],
      },
      'ja'
    );
    expect(html).toContain('2026\u00a0全国<wbr>ロボットコンテスト<wbr>優秀賞');
  });

  it('omits the award year when the official award name already carries it', () => {
    const html = generateProfileBento({
      awards: [
        {
          name: '2026 예시 공모전 장려상',
          organization: '예시대학교',
          year: '2026',
        },
        { name: '공로상', organization: '테스트기관', year: '2025' },
      ],
    });
    expect(html).toContain(
      '2026\u00a0예시 공모전 장려상 <span class="profile-card__muted">예시대학교</span></li>'
    );
    expect(html).toContain(
      '공로상 <span class="profile-card__muted">테스트기관</span> (2025)</li>'
    );
  });

  it('links OSS contributions with safe https url + noopener', () => {
    const html = generateProfileBento(full);
    expect(html).toContain('href="https://github.com/example-user/example"');
    expect(html).toContain('rel="noopener"');
  });

  it('neutralizes a non-http OSS url to #', () => {
    const html = generateProfileBento({
      ossContributions: [{ name: 'evil', url: 'javascript:alert(1)' }],
    });
    expect(html).not.toContain('javascript:');
    expect(html).toContain('href="#"');
  });

  it.each([
    ['ko', '단독 개발'],
    ['en', 'Solo developer'],
    ['ja', '個人開発'],
  ])('renders the canonical role and personal contribution for %s', (locale, role) => {
    const html = generateProfileBento(
      {
        ossContributions: [
          {
            name: 'Example',
            role: 'Solo developer',
            contribution: 'Built A & B',
            description: 'Overview',
          },
          { name: 'Legacy', role: 'Reviewer', description: 'Reviewed <changes>' },
          { name: 'Name only' },
        ],
      },
      locale
    );
    expect(html).toContain(`${role} · Built A &amp; B`);
    expect(html).not.toContain('Overview');
    expect(html).toContain('Reviewer · Reviewed &lt;changes&gt;');
    expect(html).toContain('<li>Name only</li>');
  });

  it('escapes HTML in user-controlled fields', () => {
    const html = generateProfileBento({
      education: { school: '<script>x</script>' },
    });
    expect(html).not.toContain('<script>x');
    expect(html).toContain('&lt;script&gt;');
  });

  it('omits sections that have no data', () => {
    const html = generateProfileBento({ military: { status: '예시복무' } });
    expect(html).toContain('profile-card__label">병역<');
    expect(html).not.toContain('학력');
    expect(html).not.toContain('수상');
  });
});
