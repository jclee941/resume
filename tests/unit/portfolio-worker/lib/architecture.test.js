const { renderCaseArchitecture } = require('../../../../apps/portfolio/lib/cards/architecture');
const { CASE_STUDIES } = require('../../../../apps/portfolio/lib/hero-content-data');

describe('renderCaseArchitecture', () => {
  test('renders every configured CASE_STUDIES diagram as structured architecture-steps without raw ASCII fallback', () => {
    expect(CASE_STUDIES.length).toBeGreaterThan(0);
    for (const item of CASE_STUDIES) {
      for (const locale of ['ko', 'en', 'ja']) {
        const html = renderCaseArchitecture(item.architecture, locale);
        expect(html).toContain('class="architecture-flow"');
        expect(html).toContain('class="architecture-steps"');
        expect(html).not.toContain('class="architecture-diagram"');
        expect(html).not.toContain('┌');
      }
    }
  });

  test('renders linear diagrams as ordered numbered steps', () => {
    const diagram = [
      '┌──────────┐',
      '│ Edge     │',
      '│ Ingress  │',
      '└────┬─────┘',
      '     ▼',
      '┌──────────┐',
      '│ App      │',
      '│ Tier     │',
      '└────┬─────┘',
      '     ▼',
      '┌──────────┐',
      '│ Primary  │',
      '│ Store    │',
      '└──────────┘',
    ].join('\n');
    const html = renderCaseArchitecture(diagram, 'ko');
    expect(html.match(/class="architecture-step"/g)).toHaveLength(3);
    expect(html).toContain('Edge Ingress');
    expect(html).toContain('Primary Store');
  });

  test('preserves captions on captioned fork diagrams alongside equal-height parallel outputs', () => {
    const diagram = [
      '┌───────────┐',
      '│ Ingest    │',
      '│ Queue     │',
      '└─────┬─────┘',
      '      ▼ TLS Channel',
      '┌───────────┐',
      '│ API       │',
      '│ Gateway   │',
      '└─────┬─────┘',
      '      ├──────────┐',
      '      ▼          ▼',
      '┌──────────┐ ┌────────┐',
      '│ Feed     │ │ Web    │',
      '│ Sync     │ │ Panel  │',
      '└──────────┘ └────────┘',
    ].join('\n');
    const html = renderCaseArchitecture(diagram, 'en');
    expect(html).toContain('architecture-step--captioned');
    expect(html).toContain('architecture-step--fork');
    expect(html).toContain('<span class="architecture-step__caption">TLS Channel</span>');
    expect(html).toContain('class="architecture-outputs"');
    expect(html).not.toContain('architecture-outputs--chained');
    expect(html).toContain('aria-label="Parallel outputs"');
    expect(html).toContain('Feed Sync');
    expect(html).toContain('Web Panel');
  });

  test('renders continuing branch chains inside parallel outputs for multi-step forks', () => {
    const diagram = [
      '┌──────────────┐',
      '│ Source       │',
      '│ Registry     │',
      '└──────┬───────┘',
      '       ▼',
      '┌──────────────┐',
      '│ Event        │',
      '│ Dispatcher   │',
      '└──┬───────┬───┘',
      '   ▼       ▼',
      '┌────────┐ ┌──────────────┐',
      '│ Status │ │ Worker       │',
      '│ Sink   │ │ Pipeline     │',
      '└────────┘ └──────┬───────┘',
      '                  ▼',
      '          ┌──────────────┐',
      '          │ Model        │',
      '          │ Proxy        │',
      '          └──────┬───────┘',
      '                 ▼',
      '          ┌──────────────┐',
      '          │ Audit        │',
      '          │ Summary      │',
      '          └──────────────┘',
    ].join('\n');
    const html = renderCaseArchitecture(diagram, 'ko');
    expect(html).toContain('architecture-outputs--chained');
    expect(html).toContain('aria-label="병렬 출력"');
    expect(html).toContain('Status Sink');
    expect(html).toContain('class="architecture-branch-steps"');
    expect(html).toContain('Worker Pipeline');
    expect(html).toContain('Model Proxy');
    expect(html).toContain('Audit Summary');
  });

  test('falls back to monospace diagram for a single box', () => {
    const html = renderCaseArchitecture('┌──────┐\n│ Solo │\n└──────┘', 'en');
    expect(html).toContain('class="architecture-diagram"');
    expect(html).toContain('Solo');
  });
});
