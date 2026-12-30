'use strict';

const {
  generateFetchAndRateLimit,
  generatePageRoutes,
  generateStaticRoutes,
  generateHealthRoute,
  generateMetricsRoute,
  generateSeoRoutes,
  generate404,
  generateFaviconRedirect,
  generateErrorHandler,
} = require('../../apps/portfolio/lib/worker-routes');
const { ownerIdentity } = require('../helpers/owner-data');
const fs = require('fs');
const path = require('path');
const {
  generateSecurityHeaders,
  generateStaticSecurityHeaders,
  getCacheHeaders,
} = require('../../apps/portfolio/lib/security-headers');
const { applyJapaneseMeta } = require('../../apps/portfolio/lib/japanese-template/meta');
const { applyJapaneseSections } = require('../../apps/portfolio/lib/japanese-template/sections');
const { HERO_CONTENT } = require('../../apps/portfolio/lib/hero-content-data');
const { copySocialImages } = require('../../apps/portfolio/lib/build-static-assets');

function loadSeoHelpers() {
  const source = ['constants.js', 'routing-helpers.js', 'html-localization.js']
    .map((file) =>
      fs.readFileSync(
        path.resolve(__dirname, '../../apps/portfolio/lib/entry-router-utils', file),
        'utf8'
      )
    )
    .join('\n')
    .replace(/^import\s+[\s\S]*?from\s+['"].*?['"];\n?/gm, '')
    .replace(/^export\s*\{[\s\S]*?\};\n?/gm, '');
  return new Function(
    `const CONTENT_LASTMOD = '2026-10-14'; ${source}
     return { getPortfolioTargetPath, localizeHtmlDocument };`
  )();
}

function runRoute(code, request, env = {}, extras = {}) {
  return new Function(
    'request',
    'env',
    'SECURITY_HEADERS',
    'STATIC_SECURITY_HEADERS',
    'SOCIAL_SECURITY_HEADERS',
    'CACHE_POLICIES',
    'verifySession',
    'generateMetrics',
    'generateCspNonce',
    'PORTFOLIO_FONT_STYLE',
    'PORTFOLIO_STANDALONE_STYLE',
    `return (async () => {
      const url = new URL(request.url);
      const metrics = { requests_success: 0, requests_error: 0 };
      const rateLimitHeaders = { 'X-RateLimit-Limit': '120' };
      const applyNonceToHeaders = (headers, nonce) => {
        const next = { ...headers };
        if (typeof next['Content-Security-Policy'] === 'string') {
          next['Content-Security-Policy'] = nonce
            ? next['Content-Security-Policy'].split('__CSP_NONCE__').join(nonce)
            : next['Content-Security-Policy'].replace(/\\s*'nonce-__CSP_NONCE__'/g, '');
        }
        return next;
      };
      ${code}
      return null;
    })();`
  )(
    request,
    env,
    generateSecurityHeaders([]),
    generateStaticSecurityHeaders(),
    generateStaticSecurityHeaders({ corp: 'cross-origin' }),
    {
      static: getCacheHeaders('STATIC'),
      api: getCacheHeaders('API'),
    },
    extras.verifySession,
    extras.generateMetrics || (() => '# HELP http_requests_total Total\n'),
    extras.generateCspNonce || (() => 'test-nonce-123'),
    extras.fontStyle ?? '',
    extras.standaloneStyle ?? '<style>.not-found{}</style>'
  );
}

describe('Worker Routes', () => {
  it('copies exactly the three social PNGs to the private static asset directory', () => {
    const mkdir = jest.spyOn(fs, 'mkdirSync').mockImplementation(() => undefined);
    const copy = jest.spyOn(fs, 'copyFileSync').mockImplementation(() => undefined);
    try {
      copySocialImages('/portfolio');
      expect(mkdir).toHaveBeenCalledWith('/portfolio/assets/social', { recursive: true });
      expect(copy.mock.calls).toEqual(
        ['og-image.png', 'og-image-en.png', 'og-image-ja.png'].map((filename) => [
          `/portfolio/${filename}`,
          `/portfolio/assets/social/${filename}`,
        ])
      );
    } finally {
      copy.mockRestore();
      mkdir.mockRestore();
    }
  });

  describe('generateFetchAndRateLimit', () => {
    let code;
    beforeAll(() => {
      code = generateFetchAndRateLimit();
    });

    it('should return a non-empty string', () => {
      expect(typeof code).toBe('string');
      expect(code.length).toBeGreaterThan(0);
    });

    it('should contain export default with fetch handler', () => {
      expect(code).toContain('export default');
      expect(code).toMatch(/async\s+fetch\s*\(\s*request/);
    });

    it('should contain rate limiting logic', () => {
      expect(code).toContain('checkRateLimit');
      expect(code).toContain('getRateLimitHeaders');
    });

    it('should contain CORS handling', () => {
      expect(code).toContain('getCorsHeaders');
    });

    it('should contain 429 Too Many Requests response', () => {
      expect(code).toContain('429');
      expect(code).toContain('Too Many Requests');
    });

    it('should contain URL parsing', () => {
      expect(code).toContain('new URL');
      expect(code).toContain('pathname');
    });

    it('should handle preflight responses', () => {
      expect(code).toContain('preflightResponse');
    });

    it('bypasses rate limiting only for the exact local environment (fail-closed)', () => {
      // Local bypass must key on an explicit trusted signal (env.ENVIRONMENT), never the
      // request hostname or a missing client IP, and must fail closed for production,
      // preview, or any unset/misspelled value.
      expect(code).toMatch(/ENVIRONMENT\s*===\s*['"]local['"]/);
      expect(code).not.toContain('isLocalDevHost');
      expect(code).not.toMatch(/ENVIRONMENT\s*!==\s*['"]production['"]/);
      expect(code).not.toMatch(/clientIp\s*===\s*['"]unknown['"]/);
    });
  });

  describe('generatePageRoutes', () => {
    let code;
    beforeAll(() => {
      code = generatePageRoutes();
    });

    it('should return a non-empty string', () => {
      expect(typeof code).toBe('string');
      expect(code.length).toBeGreaterThan(0);
    });

    it('should contain root route with INDEX_HTML', () => {
      expect(code).toContain('INDEX_HTML');
    });

    it('should contain English route with INDEX_EN_HTML', () => {
      expect(code).toContain('/en');
      expect(code).toContain('INDEX_EN_HTML');
    });

    it('should contain SECURITY_HEADERS', () => {
      expect(code).toContain('SECURITY_HEADERS');
    });

    it('should contain CACHE_POLICIES', () => {
      expect(code).toContain('CACHE_POLICIES');
    });

    it('should contain /assets/ route handling', () => {
      expect(code).toContain('/assets/');
    });

    it('should not reference Elasticsearch logging', () => {
      expect(code).not.toContain('logToElasticsearch');
    });

    it.each([
      ['GET', '/ko'],
      ['GET', '/ko/'],
      ['HEAD', '/ko'],
      ['HEAD', '/ko/'],
    ])('redirects %s %s to the Korean canonical with its query', async (method, pathname) => {
      const { getPortfolioTargetPath } = loadSeoHelpers();
      const url = new URL(`https://example.com${pathname}?source=a%2Fb&lang=ko`);
      url.pathname = getPortfolioTargetPath(url.pathname, 'ko');
      const response = await runRoute(code, new Request(url, { method }));
      expect(response.status).toBe(301);
      expect(response.headers.get('Location')).toBe('/?source=a%2Fb&lang=ko');
      expect(await response.text()).toBe('');
    });

    it.each([
      ['GET', '/en', '/en/'],
      ['HEAD', '/en', '/en/'],
      ['GET', '/ja', '/ja/'],
      ['HEAD', '/ja', '/ja/'],
    ])(
      'redirects %s %s to trailing-slash canonical %s with its query',
      async (method, pathname, target) => {
        const { getPortfolioTargetPath } = loadSeoHelpers();
        const url = new URL(`https://example.com${pathname}?topic=security`);
        url.pathname = getPortfolioTargetPath(url.pathname, pathname.slice(1));
        const response = await runRoute(code, new Request(url, { method }));
        expect(response.status).toBe(301);
        expect(response.headers.get('Location')).toBe(`${target}?topic=security`);
        expect(await response.text()).toBe('');
      }
    );

    it('does not redirect or serve HTML for unsafe methods on non-canonical locale aliases', async () => {
      for (const alias of ['/ko/', '/en', '/ja']) {
        expect(
          await runRoute(code, new Request(`https://example.com${alias}`, { method: 'POST' }))
        ).toBeNull();
      }
    });
  });

  describe('canonical language discovery', () => {
    it('includes canonical locale and case study pages in both sitemap sources', () => {
      const worker = fs.readFileSync(
        path.resolve(__dirname, '../../apps/portfolio/worker.js'),
        'utf8'
      );
      const sitemap = JSON.parse(worker.match(/^export const SITEMAP_XML = (.+);$/m)[1]);
      const casePages = JSON.parse(worker.match(/^const CASE_PAGES = (.+);$/m)[1]);
      const caseUrls = [
        ...sitemap.matchAll(/<loc>https:\/\/resume\.jclee\.me([^<]*\/cases\/[^<]+)<\/loc>/g),
      ].map(([, pathname]) => pathname);
      expect(caseUrls.sort()).toEqual(Object.keys(casePages).sort());
      const staticSitemap = fs.readFileSync(
        path.resolve(__dirname, '../../apps/portfolio/sitemap.xml'),
        'utf8'
      );
      for (const xml of [sitemap, staticSitemap]) {
        expect([...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1])).toEqual([
          'https://resume.jclee.me/',
          'https://resume.jclee.me/en/',
          'https://resume.jclee.me/ja/',
          'https://resume.jclee.me/cases/security-operations/',
          'https://resume.jclee.me/en/cases/security-operations/',
          'https://resume.jclee.me/ja/cases/security-operations/',
          'https://resume.jclee.me/cases/finance-contract/',
          'https://resume.jclee.me/en/cases/finance-contract/',
          'https://resume.jclee.me/ja/cases/finance-contract/',
        ]);
        for (const language of ['ko-KR', 'x-default']) {
          const alternates = [
            ...xml.matchAll(new RegExp(`hreflang="${language}" href="([^"]+)"`, 'g')),
          ];
          expect(alternates).toHaveLength(9);
          expect(alternates.map((match) => match[1])).toEqual([
            ...Array(3).fill('https://resume.jclee.me/'),
            ...Array(3).fill('https://resume.jclee.me/cases/security-operations/'),
            ...Array(3).fill('https://resume.jclee.me/cases/finance-contract/'),
          ]);
        }
      }
    });

    it.each(['/', '/ko', '/ko/'])(
      'points Korean canonical and alternates at root for %s',
      (route) => {
        const { localizeHtmlDocument } = loadSeoHelpers();
        const html = localizeHtmlDocument(
          '<html><head><link rel="canonical" href="https://example.com/old" /></head></html>',
          'ko',
          route
        );
        expect(html.match(/rel="canonical" href="([^"]+)"/)[1]).toBe('https://resume.jclee.me/');
        expect(html.match(/hreflang="ko-KR" href="([^"]+)"/)[1]).toBe('https://resume.jclee.me/');
        expect(html.match(/hreflang="x-default" href="([^"]+)"/)[1]).toBe(
          'https://resume.jclee.me/'
        );
      }
    );
  });

  describe('Japanese social metadata', () => {
    it.each(['png', 'webp'])('localizes images and descriptions from the %s shell', (extension) => {
      const identity = { nameKo: 'Example', nameJa: 'サンプル', nameEn: 'Example', email: '' };
      const html = applyJapaneseMeta(
        `<html lang="ko"><head><title>Example</title>
          <meta name="description" content="old" />
          <meta property="og:description" content="old" />
          <meta name="twitter:description" content="old" />
          <meta property="og:image" content="https://resume.jclee.me/og-image.${extension}" />
          <meta name="twitter:image" content="https://resume.jclee.me/og-image.${extension}" />
          <meta property="og:image:type" content="image/${extension}" />
        </head></html>`,
        identity
      );
      const meta = Object.fromEntries(
        [...html.matchAll(/<meta (?:name|property)="([^"]+)" content="([^"]+)" \/>/g)].map(
          (match) => [match[1], match[2]]
        )
      );
      const { metaDescription, role } = HERO_CONTENT.ja;
      expect(metaDescription).toBeTruthy();
      expect(role).toBeTruthy();
      const description = `${identity.nameJa} — ${role} ポートフォリオ。${metaDescription}`;
      expect(meta.description).toBe(description);
      expect(meta['og:description']).toBe(description);
      expect(meta['twitter:description']).toBe(description);
      expect(meta['og:image']).toBe('https://resume.jclee.me/og-image-ja.png');
      expect(meta['twitter:image']).toBe(meta['og:image']);
      expect(meta['og:image:type']).toBe('image/png');
    });

    it('falls back to a bare title when the content pack has no meta description', () => {
      const identity = { nameKo: 'Example', nameJa: 'サンプル', nameEn: 'Example', email: '' };
      jest.isolateModules(() => {
        jest.doMock('../../apps/portfolio/lib/hero-content-data', () => ({
          HERO_CONTENT: { ja: {} },
        }));
        const isolated = require('../../apps/portfolio/lib/japanese-template/meta');
        const html = isolated.applyJapaneseMeta(
          '<html lang="ko"><head><meta name="description" content="old" /></head></html>',
          identity
        );
        jest.dontMock('../../apps/portfolio/lib/hero-content-data');
        expect(html).toContain(
          '<meta name="description" content="サンプル - Security & Infrastructure Engineer ポートフォリオ" />'
        );
      });
    });
  });

  describe('Japanese resume download names', () => {
    it('links to the Japanese document and names it for the portfolio owner', () => {
      const identity = { nameKo: '샘플', nameJa: 'サンプル', nameEn: 'Given Family', email: '' };
      const html = applyJapaneseSections(
        [
          '<a href="/resume.pdf" download="샘플_이력서.pdf" class="a">이력서 PDF 다운로드</a>',
          '<a class="b" download="Given-Family-Resume.pdf" href="/resume.pdf">x</a>',
          '<a href="/other.pdf" download="이력서.pdf">y</a>',
        ].join(''),
        identity
      );
      expect([...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1])).toEqual([
        '/resume-ja.pdf',
        '/resume-ja.pdf',
        '/other.pdf',
      ]);
      const downloads = [...html.matchAll(/download="([^"]*)"/g)].map((match) => match[1]);
      expect(downloads).toEqual([
        'Family-Given-Resume-JA.pdf',
        'Family-Given-Resume-JA.pdf',
        '履歴書.pdf',
      ]);
    });
  });

  describe('generateStaticRoutes', () => {
    let code;
    beforeAll(() => {
      code = generateStaticRoutes();
    });

    it('should return a non-empty string', () => {
      expect(typeof code).toBe('string');
    });

    it('should contain /manifest.json route with correct content type', () => {
      expect(code).toContain('/manifest.json');
      expect(code).toContain('/manifest_en.json');
      expect(code).toContain('/manifest_ja.json');
      expect(code).toContain('MANIFEST_JA_JSON');
      expect(code).toContain('application/json');
    });

    it('should contain /sw.js route with Service-Worker-Allowed', () => {
      expect(code).toContain('/sw.js');
      expect(code).toContain('application/javascript');
      expect(code).toContain('Service-Worker-Allowed');
    });

    it('should contain /main.js route', () => {
      expect(code).toContain('/main.js');
    });

    it('should contain locale resume data routes', () => {
      expect(code).toContain('/resume-data.json');
      expect(code).toContain('/en/resume-data.json');
      expect(code).toContain('/ja/resume-data.json');
      expect(code).toContain('RESUME_DATA_EN_JSON');
      expect(code).toContain('RESUME_DATA_JA_JSON');
    });
  });

  describe('generateHealthRoute', () => {
    const opts = { version: '1.0.0', deployedAt: '2024-01-01T00:00:00Z' };
    let code;
    beforeAll(() => {
      code = generateHealthRoute(opts);
    });

    it('should return a non-empty string', () => {
      expect(typeof code).toBe('string');
      expect(code.length).toBeGreaterThan(0);
    });

    it('should contain /health path check', () => {
      expect(code).toContain('/health');
    });

    it('should interpolate version and deployedAt', () => {
      expect(code).toContain('1.0.0');
      expect(code).toContain('2024-01-01T00:00:00Z');
    });

    it('probes the JOB_DB binding and never the retired DB binding', () => {
      expect(code).toContain('env.JOB_DB.prepare');
      expect(code).not.toContain('env.DB');
    });

    it('should contain KV health check', () => {
      expect(code).toContain('env.SESSIONS');
    });

    it('should contain healthy and degraded statuses', () => {
      expect(code).toContain('healthy');
      expect(code).toContain('degraded');
    });

    it('exposes a sanitized public /api/status route', () => {
      expect(code).toContain('/api/status');
      expect(code).toContain('X-Robots-Tag');
    });

    describe('health and status responses', () => {
      async function runStatus(pathname, { failedBinding, session = null } = {}) {
        const fn = new Function(
          'request',
          'verifySession',
          'env',
          'metrics',
          'applyNonceToHeaders',
          'SECURITY_HEADERS',
          'STATIC_SECURITY_HEADERS',
          'rateLimitHeaders',
          'CACHE_POLICIES',
          `const url = new URL(request.url); return (async () => {${code}\n return null;})();`
        );
        const env = {
          JOB_DB: {
            prepare: () => ({
              first: async () => {
                if (failedBinding === 'd1') throw new Error('db boom');
                return { ok: 1 };
              },
            }),
          },
          SESSIONS: {
            get: async () => {
              if (failedBinding === 'kv') throw new Error('kv boom');
              return '1';
            },
          },
        };
        const response = await fn(
          new Request(new URL(pathname, 'https://portfolio.example')),
          async () => session,
          env,
          {
            worker_start_time: Date.now(),
            requests_total: 5,
            requests_success: 4,
            requests_error: 1,
            vitals_received: 2,
          },
          (h) => h,
          {},
          generateStaticSecurityHeaders(),
          {},
          { api: {} }
        );
        return response.json();
      }

      it.each(['/api/status', '/health'])(
        '%s omits telemetry for anonymous requests',
        async (path) => {
          const body = await runStatus(path);
          expect(body.status).toBe('healthy');
          expect(body.bindings).toEqual({ d1: { healthy: true }, kv: { healthy: true } });
          expect(typeof body.version).toBe('string');
          expect(body).not.toHaveProperty('uptime_seconds');
          expect(body).not.toHaveProperty('metrics');
        }
      );

      it('includes operational telemetry for an authenticated /health request', async () => {
        const body = await runStatus('/health', { session: { id: 'test' } });
        expect(body.metrics).toEqual({
          requests_total: 5,
          requests_success: 4,
          requests_error: 1,
          vitals_received: 2,
        });
        expect(body.uptime_seconds).toEqual(expect.any(Number));
        expect(body.bindings.d1.latency_ms).toEqual(expect.any(Number));
        expect(body.bindings.kv.latency_ms).toEqual(expect.any(Number));
      });

      it.each([
        ['/api/status', 'd1'],
        ['/api/status', 'kv'],
        ['/health', 'd1'],
        ['/health', 'kv'],
      ])(
        '%s reports degraded on %s failure without leaking diagnostics',
        async (path, failedBinding) => {
          const body = await runStatus(path, { failedBinding });
          expect(body.status).toBe('degraded');
          expect(body.bindings).toEqual({
            d1: { healthy: failedBinding !== 'd1' },
            kv: { healthy: failedBinding !== 'kv' },
          });
          expect(body).not.toHaveProperty('metrics');
          expect(body).not.toHaveProperty('uptime_seconds');
          expect(JSON.stringify(body)).not.toContain('boom');
        }
      );

      it.each(['/health', '/api/status'])(
        '%s probes JOB_DB and SESSIONS concurrently rather than sequentially',
        async (pathname) => {
          const fn = new Function(
            'request',
            'verifySession',
            'env',
            'metrics',
            'applyNonceToHeaders',
            'SECURITY_HEADERS',
            'STATIC_SECURITY_HEADERS',
            'rateLimitHeaders',
            'CACHE_POLICIES',
            `const url = new URL(request.url); return (async () => {${code}\n return null;})();`
          );
          let resolveD1;
          let resolveKv;
          let d1Started = false;
          let kvStarted = false;
          const env = {
            JOB_DB: {
              prepare: () => ({
                first: () => {
                  d1Started = true;
                  return new Promise((resolve) => {
                    resolveD1 = () => resolve({ ok: 1 });
                  });
                },
              }),
            },
            SESSIONS: {
              get: () => {
                kvStarted = true;
                return new Promise((resolve) => {
                  resolveKv = () => resolve('1');
                });
              },
            },
          };

          const responsePromise = fn(
            new Request(new URL(pathname, 'https://portfolio.example')),
            async () => null,
            env,
            {
              worker_start_time: Date.now(),
              requests_total: 1,
              requests_success: 0,
              requests_error: 0,
              vitals_received: 0,
            },
            (h) => h,
            {},
            generateStaticSecurityHeaders(),
            {},
            { api: {} }
          );

          await Promise.resolve();
          await Promise.resolve();
          expect(d1Started).toBe(true);
          expect(kvStarted).toBe(true);

          resolveD1();
          resolveKv();
          const response = await responsePromise;
          const body = await response.json();
          expect(body.status).toBe('healthy');
          expect(body.bindings).toEqual({ d1: { healthy: true }, kv: { healthy: true } });
        }
      );
    });
  });

  describe('generateMetricsRoute', () => {
    let code;
    beforeAll(() => {
      code = generateMetricsRoute();
    });

    it('should return a non-empty string', () => {
      expect(typeof code).toBe('string');
    });

    it('should contain /metrics path', () => {
      expect(code).toContain('/metrics');
    });

    it('should contain generateMetrics call', () => {
      expect(code).toContain('generateMetrics');
    });

    it('should return text/plain content type with noindex header', () => {
      expect(code).toContain('text/plain');
      expect(code).toContain('X-Robots-Tag');
    });

    it('rejects unauthenticated requests with 401 and serves Prometheus metrics to authenticated sessions', async () => {
      const unauth = await runRoute(
        code,
        new Request('https://example.com/metrics'),
        {},
        { verifySession: async () => null }
      );
      expect(unauth.status).toBe(401);
      expect(unauth.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
      expect(await unauth.json()).toEqual({ error: 'Unauthorized' });

      const authed = await runRoute(
        code,
        new Request('https://example.com/metrics'),
        {},
        { verifySession: async () => ({ email: 'admin@example.com' }) }
      );
      expect(authed.status).toBe(200);
      expect(authed.headers.get('Content-Type')).toContain('text/plain');
      expect(await authed.text()).toContain('# HELP');

      const wrongBearer = await runRoute(
        code,
        new Request('https://example.com/metrics', {
          headers: { Authorization: 'Bearer wrong-token' },
        }),
        { METRICS_TOKEN: 'scrape-secret-123' },
        { verifySession: async () => null }
      );
      expect(wrongBearer.status).toBe(401);

      const validBearer = await runRoute(
        code,
        new Request('https://example.com/metrics', {
          headers: { Authorization: 'Bearer scrape-secret-123' },
        }),
        { METRICS_TOKEN: 'scrape-secret-123' },
        { verifySession: async () => null }
      );
      expect(validBearer.status).toBe(200);
      expect(validBearer.headers.get('Content-Type')).toContain('text/plain');
      expect(await validBearer.text()).toContain('# HELP');
    });
  });

  describe('generateSeoRoutes', () => {
    let code;
    beforeAll(() => {
      code = generateSeoRoutes();
    });

    it('should return a non-empty string', () => {
      expect(typeof code).toBe('string');
    });

    it('should contain /robots.txt route with text/plain', () => {
      expect(code).toContain('/robots.txt');
      expect(code).toContain('text/plain');
    });

    it('should contain /sitemap.xml route with application/xml', () => {
      expect(code).toContain('/sitemap.xml');
      expect(code).toContain('application/xml');
    });

    it('should contain OG image routes with image/webp', () => {
      expect(code).toContain('/og-image.webp');
      expect(code).toContain('/og-image-en.webp');
      expect(code).toContain('image/webp');
    });

    it('should serve summary and full CV PDFs from the assets binding (no inline base64)', () => {
      expect(code).toContain('/resume.pdf');
      expect(code).toContain('/resume-full.pdf');
      expect(code).toContain('application/pdf');
      expect(code).toContain('Content-Disposition');
      // PDF is no longer inlined: route must read from env.ASSETS, not atob a const.
      expect(code).toContain('env.ASSETS');
      expect(code).not.toContain('RESUME_PDF_BASE64');
      // Must have a 404 fallback when the asset is unavailable.
      expect(code).toContain('Resume PDF not found');
    });

    it('should serve a richer RFC 9116 security.txt (Contact + Hiring + dynamic Expires)', () => {
      expect(code).toContain('/.well-known/security.txt');
      expect(code).toContain(`Contact: mailto:${ownerIdentity('ko').email}`);
      expect(code).toContain('Hiring:');
      expect(code).toContain('Expires:');
      expect(code).toContain('Preferred-Languages: ko, en, ja');
    });

    describe('/resume.pdf route execution (mocked env.ASSETS)', () => {
      // Wrap the generated route fragment in an executable handler so we test
      // real runtime behaviour, not just the generated source string.
      function buildHandler() {
        const body = `
          return (async () => {
            ${generateSeoRoutes()}
            return new Response('no-match', { status: 418 });
          })();`;
        return new Function(
          'url',
          'request',
          'env',
          'metrics',
          'rateLimitHeaders',
          'SECURITY_HEADERS',
          'STATIC_SECURITY_HEADERS',
          'SOCIAL_SECURITY_HEADERS',
          'CACHE_POLICIES',
          'applyNonceToHeaders',
          'Response',
          'Request',
          'URL',
          'Headers',
          body
        );
      }

      const baseDeps = () => ({
        metrics: { requests_success: 0, requests_error: 0 },
        rateLimitHeaders: {},
        SECURITY_HEADERS: {},
        STATIC_SECURITY_HEADERS: generateStaticSecurityHeaders(),
        SOCIAL_SECURITY_HEADERS: generateStaticSecurityHeaders({ corp: 'cross-origin' }),
        CACHE_POLICIES: { static: {} },
        applyNonceToHeaders: (h) => h,
      });

      it.each(['/resume.pdf', '/resume-full.pdf', '/resume-en.pdf', '/resume-ja.pdf'])(
        'serves %s from its matching static asset',
        async (assetPath) => {
          const handler = buildHandler();
          const deps = baseDeps();
          const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]); // %PDF
          const env = {
            ASSETS: {
              fetch: async (request) => {
                expect(new URL(request.url).pathname).toBe(assetPath);
                return new Response(pdfBytes, {
                  status: 200,
                  headers: { 'Content-Type': 'application/octet-stream' },
                });
              },
            },
          };
          const res = await handler(
            new URL(assetPath, 'https://example.com'),
            new Request(new URL(assetPath, 'https://example.com')),
            env,
            deps.metrics,
            deps.rateLimitHeaders,
            deps.SECURITY_HEADERS,
            deps.STATIC_SECURITY_HEADERS,
            deps.SOCIAL_SECURITY_HEADERS,
            deps.CACHE_POLICIES,
            deps.applyNonceToHeaders,
            Response,
            Request,
            URL,
            Headers
          );
          expect(res.status).toBe(200);
          expect(res.headers.get('Content-Type')).toBe('application/pdf');
          expect(res.headers.get('Content-Disposition')).toMatch(/filename="resume_[^"]+\.pdf"/);
          expect(deps.metrics.requests_success).toBe(1);
          const buf = new Uint8Array(await res.arrayBuffer());
          expect(Array.from(buf.slice(0, 4))).toEqual([0x25, 0x50, 0x44, 0x46]);
        }
      );

      it('returns 404 when the asset is missing', async () => {
        const handler = buildHandler();
        const deps = baseDeps();
        const env = {
          ASSETS: { fetch: async () => new Response('not found', { status: 404 }) },
        };
        const res = await handler(
          new URL('https://example.com/resume.pdf'),
          new Request('https://example.com/resume.pdf'),
          env,
          deps.metrics,
          deps.rateLimitHeaders,
          deps.SECURITY_HEADERS,
          deps.STATIC_SECURITY_HEADERS,
          deps.SOCIAL_SECURITY_HEADERS,
          deps.CACHE_POLICIES,
          deps.applyNonceToHeaders,
          Response,
          Request,
          URL,
          Headers
        );
        expect(res.status).toBe(404);
        expect(deps.metrics.requests_error).toBe(1);
      });

      it('returns 404 when env.ASSETS binding is absent', async () => {
        const handler = buildHandler();
        const deps = baseDeps();
        const res = await handler(
          new URL('https://example.com/resume.pdf'),
          new Request('https://example.com/resume.pdf'),
          {},
          deps.metrics,
          deps.rateLimitHeaders,
          deps.SECURITY_HEADERS,
          deps.STATIC_SECURITY_HEADERS,
          deps.SOCIAL_SECURITY_HEADERS,
          deps.CACHE_POLICIES,
          deps.applyNonceToHeaders,
          Response,
          Request,
          URL,
          Headers
        );
        expect(res.status).toBe(404);
      });
    });

    it('should still base64-decode the OG image binary routes', () => {
      expect(code).toContain('atob');
      expect(code).toContain('OG_IMAGE_BASE64');
    });

    it.each(['og-image.png', 'og-image-en.png', 'og-image-ja.png'])(
      'serves %s bytes through ASSETS with the WebP cache policy',
      async (filename) => {
        const bytes = fs.readFileSync(path.resolve(__dirname, '../../apps/portfolio', filename));
        const fetch = jest.fn(async () => new Response(bytes));
        const response = await runRoute(code, new Request(`https://example.com/${filename}`), {
          ASSETS: { fetch },
        });
        expect(new URL(fetch.mock.calls[0][0].url).pathname).toBe(`/social/${filename}`);
        expect(response.status).toBe(200);
        expect(response.headers.get('Content-Type')).toBe('image/png');
        expect(response.headers.get('Cache-Control')).toBe(
          getCacheHeaders('STATIC')['Cache-Control']
        );
        expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
        expect(response.headers.get('Cross-Origin-Resource-Policy')).toBe('cross-origin');
        expect(response.headers.get('Content-Security-Policy')).toBeNull();
        expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
      }
    );

    it.each([{}, { ASSETS: { fetch: async () => new Response('Not Found', { status: 404 }) } }])(
      'preserves a plain-text miss when PNG assets are unavailable',
      async (env) => {
        const response = await runRoute(code, new Request('https://example.com/og-image.png'), env);
        expect(response.status).toBe(404);
        expect(response.headers.get('Content-Type')).toBe('text/plain');
        expect(await response.text()).toBe('Not Found');
      }
    );

    describe('conditional and range requests (mocked env.ASSETS)', () => {
      const etag = '"asset-etag"';
      const bytes = Buffer.from(Array.from({ length: 300 }, (_, index) => index % 256));
      const url = 'https://example.com/og-image.png';

      // Like workerd's ASSETS binding: strong ETag, no Last-Modified, Range ignored (always the
      // full 200 body), and the WHOLE If-None-Match value compared with the ETag (exact or W/
      // prefixed), so a list or * never matches and only a lone tag earns a 304.
      function mockAssets() {
        return jest.fn(async (/** @type {Request} */ assetRequest) => {
          const match = assetRequest.headers.get('If-None-Match');
          if (match && (match === etag || match === `W/${etag}`)) {
            return new Response(null, { status: 304, headers: { ETag: etag } });
          }
          return new Response(assetRequest.method === 'HEAD' ? null : bytes, {
            headers: { ETag: etag, 'Content-Type': 'image/png' },
          });
        });
      }

      /** @param {Record<string, string>} headers @param {string} [method] */
      function request(headers, method = 'GET') {
        const fetch = mockAssets();
        return runRoute(code, new Request(url, { method, headers }), { ASSETS: { fetch } }).then(
          (response) => ({ response, fetch })
        );
      }

      it('serves a 200 with exactly the asset ETag', async () => {
        const { response } = await request({});
        expect(response.status).toBe(200);
        expect(response.headers.get('ETag')).toBe(etag);
        expect(response.headers.get('Accept-Ranges')).toBe('bytes');
        expect(response.headers.get('Content-Type')).toBe('image/png');
        expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
      });

      it('answers a matching If-None-Match with a bodiless 304 and the same headers', async () => {
        const { response, fetch } = await request({
          'If-None-Match': etag,
          'If-Modified-Since': 'Wed, 01 Jan 2025 00:00:00 GMT',
        });
        expect(response.status).toBe(304);
        expect(response.headers.get('ETag')).toBe(etag);
        expect(response.headers.get('Content-Type')).toBe('image/png');
        expect(response.headers.get('Cache-Control')).toBe(
          getCacheHeaders('STATIC')['Cache-Control']
        );
        expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
        expect(await response.text()).toBe('');
        // The route decides itself: ASSETS only ever sees the method.
        const forwarded = fetch.mock.calls[0][0].headers;
        expect(forwarded.has('If-None-Match')).toBe(false);
        expect(forwarded.has('If-Modified-Since')).toBe(false);
      });

      it('serves the full PNG when If-None-Match does not match', async () => {
        const { response } = await request({ 'If-None-Match': '"other"' });
        expect(response.status).toBe(200);
        expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
      });

      it.each([
        ['a matching tag list', `"old", ${etag}`],
        ['a list with the match first', `${etag}, "old"`],
        ['the wildcard', '*'],
        ['a weak tag', `W/${etag}`],
        ['a weak tag inside a list', `"old", W/${etag}`],
      ])('answers %s with a bodiless 304 and one strong ETag', async (_name, value) => {
        const { response } = await request({ 'If-None-Match': value });
        expect(response.status).toBe(304);
        expect(response.headers.get('ETag')).toBe(etag);
        expect(response.headers.get('Content-Type')).toBe('image/png');
        expect(response.headers.get('Cache-Control')).toBe(
          getCacheHeaders('STATIC')['Cache-Control']
        );
        expect(await response.text()).toBe('');
      });

      it.each(['"old", "older"', '"asset-etag-2"', 'W/"other"'])(
        'serves the full PNG for the non-matching list %s',
        async (value) => {
          const { response } = await request({ 'If-None-Match': value });
          expect(response.status).toBe(200);
          expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
        }
      );

      it('ignores If-Modified-Since because ASSETS sends no Last-Modified', async () => {
        const { response } = await request({
          'If-Modified-Since': 'Wed, 01 Jan 2099 00:00:00 GMT',
        });
        expect(response.status).toBe(200);
      });

      it('answers HEAD plus a matching If-None-Match with 304', async () => {
        const { response } = await request({ 'If-None-Match': `"old", ${etag}` }, 'HEAD');
        expect(response.status).toBe(304);
        expect(response.headers.get('ETag')).toBe(etag);
        expect(await response.text()).toBe('');
      });

      it('lets a matching If-None-Match list beat Range and If-Range with a 304', async () => {
        const listed = await request({ 'If-None-Match': `"old", ${etag}`, Range: 'bytes=0-9' });
        expect(listed.response.status).toBe(304);
        const withIfRange = await request({
          'If-None-Match': '*',
          Range: 'bytes=0-9',
          'If-Range': etag,
        });
        expect(withIfRange.response.status).toBe(304);
      });

      it('still serves the range when the If-None-Match list does not match', async () => {
        const { response } = await request({ 'If-None-Match': '"old"', Range: 'bytes=0-99' });
        expect(response.status).toBe(206);
        expect(response.headers.get('Content-Range')).toBe('bytes 0-99/300');
        expect((await response.arrayBuffer()).byteLength).toBe(100);
      });

      it('answers a byte range with 206, Content-Range and exactly those bytes', async () => {
        const { response, fetch } = await request({ Range: 'bytes=0-99' });
        expect(response.status).toBe(206);
        expect(response.headers.get('Content-Range')).toBe('bytes 0-99/300');
        expect(response.headers.get('ETag')).toBe(etag);
        expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes.subarray(0, 100));
        expect(fetch.mock.calls[0][0].headers.has('Range')).toBe(false);
      });

      it.each([
        ['bytes=250-', 'bytes 250-299/300', 50],
        ['bytes=-20', 'bytes 280-299/300', 20],
        ['bytes=290-9999', 'bytes 290-299/300', 10],
      ])('resolves %s to %s', async (range, contentRange, length) => {
        const { response } = await request({ Range: range });
        expect(response.status).toBe(206);
        expect(response.headers.get('Content-Range')).toBe(contentRange);
        expect((await response.arrayBuffer()).byteLength).toBe(length);
      });

      it.each(['bytes=300-', 'bytes=999999999-', 'bytes=-0'])(
        'answers unsatisfiable %s with 416 and the size',
        async (range) => {
          const { response } = await request({ Range: range });
          expect(response.status).toBe(416);
          expect(response.headers.get('Content-Range')).toBe('bytes */300');
          expect(await response.text()).toBe('');
        }
      );

      it.each(['bytes=0-1,5-9', 'bytes=9-2', 'items=0-5', 'bytes=-'])(
        'ignores the unsupported range %s and serves the full PNG',
        async (range) => {
          const { response } = await request({ Range: range });
          expect(response.status).toBe(200);
          expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
        }
      );

      it('honors If-Range only when it equals the current ETag', async () => {
        const fresh = await request({ Range: 'bytes=0-9', 'If-Range': etag });
        expect(fresh.response.status).toBe(206);
        const stale = await request({ Range: 'bytes=0-9', 'If-Range': '"old"' });
        expect(stale.response.status).toBe(200);
        expect((await stale.response.arrayBuffer()).byteLength).toBe(bytes.length);
      });

      it('answers HEAD with 200, the ETag and no body', async () => {
        const { response } = await request({ Range: 'bytes=0-9' }, 'HEAD');
        expect(response.status).toBe(200);
        expect(response.headers.get('ETag')).toBe(etag);
        expect(response.headers.get('Content-Type')).toBe('image/png');
        expect(await response.text()).toBe('');
      });

      it('never turns an ASSETS 206 into a 404', async () => {
        const fetch = jest.fn(async () => new Response('part', { status: 206 }));
        const response = await runRoute(code, new Request(url), { ASSETS: { fetch } });
        expect(response.status).toBe(206);
      });

      it('keeps the plain-text 404 for other ASSETS failures', async () => {
        const fetch = jest.fn(async () => new Response('boom', { status: 500 }));
        const response = await runRoute(
          code,
          new Request(url, { headers: { 'If-None-Match': etag } }),
          { ASSETS: { fetch } }
        );
        expect(response.status).toBe(404);
        expect(response.headers.get('Content-Type')).toBe('text/plain');
      });
    });
  });

  describe('generate404', () => {
    let code;
    beforeAll(() => {
      code = generate404();
    });

    it('should return a non-empty string', () => {
      expect(typeof code).toBe('string');
    });

    it('should contain 404 status', () => {
      expect(code).toContain('404');
    });

    it('should contain Not Found message', () => {
      expect(code).toContain('Not Found');
    });

    it('returns a noindex styled multilingual HTML page with dynamic CSP nonce', async () => {
      const response = await runRoute(code, new Request('https://example.com/missing-page'));
      const html = await response.text();
      expect(response.status).toBe(404);
      expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(response.headers.get('Content-Security-Policy')).toContain("'nonce-test-nonce-123'");
      expect(html).toMatch(/^<!doctype html>/);
      expect(html).toContain('<html lang="ko" data-theme="dark">');
      expect(html).toContain('<meta name="robots" content="noindex">');
      expect(html).toContain('<meta name="color-scheme" content="dark">');
      expect(html).toContain('<h1 id="not-found-title" class="not-found__title">404</h1>');
      expect([...html.matchAll(/<a href="([^"]+)"/g)].map((match) => match[1])).toEqual([
        '/',
        '/en/',
        '/ja/',
      ]);
      expect(html).toContain('<style>.not-found{}</style>');
      expect(html).not.toMatch(/<script|style=/i);
    });

    it.each([
      ['GET', '/api/missing', undefined],
      ['GET', '/api', undefined],
      ['GET', '/assets/missing', undefined],
      ['GET', '/fonts/missing', undefined],
      ['GET', '/missing.png', undefined],
      ['GET', '/missing.js', undefined],
      ['HEAD', '/missing.png', undefined],
      ['POST', '/missing-page', undefined],
      ['GET', '/missing-page', { Accept: 'application/json' }],
      ['GET', '/missing-page', { Accept: 'text/plain' }],
    ])('keeps the plain-text 404 for %s %s', async (method, pathname, headers) => {
      const response = await runRoute(
        code,
        new Request(`https://example.com${pathname}`, { method, headers })
      );
      expect(response.status).toBe(404);
      expect(response.headers.get('Content-Type')).toBe('text/plain');
      expect(await response.text()).toBe(method === 'HEAD' ? '' : 'Not Found');
    });

    it('gives HEAD the same status and Content-Type as GET for a page path with empty body', async () => {
      const get = await runRoute(code, new Request('https://example.com/nope'));
      const head = await runRoute(
        code,
        new Request('https://example.com/nope', { method: 'HEAD' })
      );
      expect(head.status).toBe(get.status);
      expect(head.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
      expect(head.headers.get('Content-Type')).toBe(get.headers.get('Content-Type'));
      expect(await head.text()).toBe('');
    });
  });

  describe('generateFaviconRedirect', () => {
    let code;
    beforeAll(() => {
      code = generateFaviconRedirect();
    });

    it('should return a non-empty string', () => {
      expect(typeof code).toBe('string');
      expect(code.length).toBeGreaterThan(0);
    });

    it('should match /favicon.ico pathname', () => {
      expect(code).toContain('/favicon.ico');
    });

    it('should redirect to /assets/favicon.svg with 308', () => {
      expect(code).toContain('/assets/favicon.svg');
      expect(code).toContain('308');
      expect(code).toContain('Response.redirect');
    });
  });

  describe('generateErrorHandler', () => {
    const opts = { version: '1.0.0' };
    let code;
    beforeAll(() => {
      code = generateErrorHandler(opts);
    });

    it('should return a non-empty string', () => {
      expect(typeof code).toBe('string');
    });

    it('should contain catch block for error handling', () => {
      expect(code).toContain('catch');
    });

    it('logs the failure to Workers Logs instead of a D1 table', () => {
      expect(code).toContain('console.error');
      expect(code).not.toContain('INSERT INTO');
    });

    it('logs an unhandled request error with console.error', async () => {
      const failure = new Error('boom');
      const body = code.trimEnd().replace(/\};$/, '').trimEnd().replace(/\}$/, '');
      const run = new Function(
        'thrown',
        'request',
        'url',
        'metrics',
        'applyNonceToHeaders',
        'SECURITY_HEADERS',
        'STATIC_SECURITY_HEADERS',
        'rateLimitHeaders',
        'CACHE_POLICIES',
        `return (async () => { try { throw thrown; ${body} })();`
      );
      const metrics = { requests_error: 0 };
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const response = await run(
          failure,
          { method: 'GET' },
          { pathname: '/boom' },
          metrics,
          (headers) => headers,
          {},
          generateStaticSecurityHeaders(),
          {},
          { api: {} }
        );
        expect(response.status).toBe(500);
        expect(metrics.requests_error).toBe(1);
        expect(errorSpy).toHaveBeenCalledWith('[worker 1.0.0] GET /boom failed:', failure.stack);
      } finally {
        errorSpy.mockRestore();
      }
    });

    it('should contain 500 Internal Server Error', () => {
      expect(code).toContain('500');
      expect(code).toContain('Internal Server Error');
    });

    it('should interpolate version', () => {
      expect(code).toContain('1.0.0');
    });
  });
});
