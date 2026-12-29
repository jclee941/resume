const path = require('path');
const fs = require('fs');

function loadEntryRouterUtils() {
  const moduleDir = path.resolve(__dirname, '../../../../apps/portfolio/lib/entry-router-utils');
  const moduleFiles = [
    'constants.js',
    'request-parsing.js',
    'routing-helpers.js',
    'html-localization.js',
    'response-headers.js',
    'profile-sync-proxy.js',
  ];
  const transformedSource = moduleFiles
    .map((fileName) => fs.readFileSync(path.join(moduleDir, fileName), 'utf8'))
    .join('\n')
    .replace(/^import\s+[\s\S]*?from\s+['"].*?['"];\n?/gm, '')
    .replace(/^export\s*\{[\s\S]*?\};\n?/gm, '');

  const module = { exports: {} };
  const factory = new Function(
    'module',
    'exports',
    'SITEMAP_XML',
    'Request',
    'Response',
    'Headers',
    'URL',
    `const CONTENT_LASTMOD = '2024-01-01';
${transformedSource}
module.exports = {
  LAST_MODIFIED,
  SITEMAP_ETAG,
  DEFAULT_LANGUAGE,
  JOB_ROUTE_PREFIX,
  LOCALE_ROUTES,
  SITEMAP_XML,
  detectRequestLanguage,
  getPortfolioTargetPath,
  isHtmlResponse,
  localizeHtmlResponse,
  applyResponseHeaders,
  createSingleWorkerProfileSyncRequest,
  createSingleWorkerProfileSyncStatusRequest,
  isSingleWorkerProfileSyncTrigger,
  getSingleWorkerProfileSyncStatusId,
};`
  );

  const sitemap = fs.readFileSync(path.resolve(moduleDir, '../../sitemap.xml'), 'utf8');
  factory(module, module.exports, sitemap, Request, Response, Headers, URL);
  return module.exports;
}

describe('entry-router-utils', () => {
  let utils;

  beforeAll(() => {
    utils = loadEntryRouterUtils();
  });

  describe('detectRequestLanguage', () => {
    test('prefers language from path', () => {
      const request = new Request('https://resume.jclee.me/en/', {
        headers: { 'Accept-Language': 'ja,en;q=0.8' },
      });

      expect(utils.detectRequestLanguage(request, '/en/')).toEqual({
        language: 'en',
        source: 'path',
      });
    });

    test('uses Accept-Language ranking when path has no locale (ja wins with highest q)', () => {
      const request = new Request('https://resume.jclee.me/', {
        headers: { 'Accept-Language': 'en-US;q=0.5,ja;q=1.0,ko;q=0.8' },
      });

      // Note: 'ja' is now supported; ja has highest q so ja wins
      expect(utils.detectRequestLanguage(request, '/')).toEqual({
        language: 'ja',
        source: 'accept-language',
      });
    });

    test('falls back to default when no supported language is present', () => {
      const request = new Request('https://resume.jclee.me/', {
        headers: { 'Accept-Language': 'fr;q=0,es;q=0' },
      });

      expect(utils.detectRequestLanguage(request, '/')).toEqual({
        language: 'ko',
        source: 'default',
      });
    });

    test('falls back to default when header is missing', () => {
      const request = new Request('https://resume.jclee.me/');

      expect(utils.detectRequestLanguage(request, '/')).toEqual({
        language: 'ko',
        source: 'default',
      });
    });
  });

  describe('getPortfolioTargetPath', () => {
    test('preserves locale aliases so the portfolio worker emits 301 canonical redirects', () => {
      expect(utils.getPortfolioTargetPath('/en', 'en')).toBe('/en');
      expect(utils.getPortfolioTargetPath('/en/', 'en')).toBe('/en/');
      expect(utils.getPortfolioTargetPath('/ko', 'ko')).toBe('/ko');
      expect(utils.getPortfolioTargetPath('/ja', 'ja')).toBe('/ja');
      expect(utils.getPortfolioTargetPath('/ja/', 'ja')).toBe('/ja/');
    });

    test('root is always Korean canonical regardless of detected language', () => {
      expect(utils.getPortfolioTargetPath('/', 'en')).toBe('/');
      expect(utils.getPortfolioTargetPath('/', 'ja')).toBe('/');
      expect(utils.getPortfolioTargetPath('/', 'ko')).toBe('/');
    });

    test('returns original path for non-root routes', () => {
      expect(utils.getPortfolioTargetPath('/projects', 'en')).toBe('/projects');
    });
  });

  describe('response localization and headers', () => {
    test('detects HTML response content type', () => {
      const htmlResponse = new Response('<html></html>', {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
      const jsonResponse = new Response('{"ok":true}', {
        headers: { 'Content-Type': 'application/json' },
      });

      expect(utils.isHtmlResponse(htmlResponse)).toBe(true);
      expect(utils.isHtmlResponse(jsonResponse)).toBe(false);
    });

    test('localizes html and injects hreflang links into head (ko/en/ja/x-default)', async () => {
      const response = new Response('<html lang="ko"><head></head><body>Hello</body></html>', {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });

      const localized = await utils.localizeHtmlResponse(response, 'en');
      const text = await localized.text();

      expect(text).toContain('hreflang="ko-KR"');
      expect(text).toContain('hreflang="en-US"');
      expect(text).toContain('hreflang="ja-JP"');
      expect(text).toContain('hreflang="x-default"');
    });

    test('preserves BreadcrumbList Home item on /en/ when /en/ is already an item', async () => {
      const html = `<html><head><script type="application/ld+json">{
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        "itemListElement": [
          { "@type": "ListItem", "position": 1, "name": "Home", "item": "https://resume.jclee.me/" },
          { "@type": "ListItem", "position": 2, "name": "English", "item": "https://resume.jclee.me/en/" }
        ]
      }</script></head><body>Hello</body></html>`;

      const localized = await utils.localizeHtmlResponse(
        new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
        'en',
        '/en/'
      );
      const text = await localized.text();

      expect(text).toContain('"name": "Home", "item": "https://resume.jclee.me/"');
      expect(text).toContain('"name": "English", "item": "https://resume.jclee.me/en/"');
    });

    test('localizes html without head and strips alternate links', async () => {
      const response = new Response(
        '<html><body><link rel="alternate" hreflang="fr" href="https://x" />No head</body></html>',
        {
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }
      );

      const localized = await utils.localizeHtmlResponse(response, 'en');
      const text = await localized.text();

      expect(text).toContain('<html lang="en">');
      expect(text).not.toContain('hreflang="fr"');
    });

    test('applies cache, vary, language, last-modified and etag headers', async () => {
      const response = new Response('ok', {
        headers: {
          Vary: 'Accept-Encoding',
        },
      });

      const wrapped = utils.applyResponseHeaders(response, '/health', {
        language: 'en',
        source: 'path',
        varyAcceptLanguage: true,
      });

      expect(wrapped.headers.get('Cache-Control')).toBe('no-cache, no-store, must-revalidate');
      expect(wrapped.headers.get('Vary')).toContain('Accept-Encoding');
      expect(wrapped.headers.get('Vary')).toContain('Accept-Language');
      expect(wrapped.headers.get('X-Detected-Language')).toBe('en');
      expect(wrapped.headers.get('X-Language-Source')).toBe('path');
      // Last-Modified is now dynamic (computed at module load time)
      expect(wrapped.headers.get('Last-Modified')).toMatch(
        /^\w{3}, \d{2} \w{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/
      );
      expect(wrapped.headers.get('ETag')).toMatch(/^W\/".*"$/);
    });

    test('preserves existing Last-Modified and ETag headers', () => {
      const response = new Response('ok', {
        headers: {
          'Last-Modified': 'Mon, 01 Jan 2001 00:00:00 GMT',
          ETag: 'W/"custom"',
        },
      });

      const wrapped = utils.applyResponseHeaders(response, '/api/automation/profile-sync');

      expect(wrapped.headers.get('Last-Modified')).toBe('Mon, 01 Jan 2001 00:00:00 GMT');
      expect(wrapped.headers.get('ETag')).toBe('W/"custom"');
      expect(wrapped.headers.get('Cache-Control')).toBe('no-store');
    });

    test('never stores merged dashboard API responses', () => {
      const wrapped = utils.applyResponseHeaders(new Response('{}'), '/job/api/applications');

      expect(wrapped.headers.get('Cache-Control')).toBe('no-store');
    });

    test('applies static and document cache branches', () => {
      const base = new Response('ok');

      const hashedAsset = utils.applyResponseHeaders(base, '/assets/main.abcdef12.js');
      expect(hashedAsset.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');

      const plainAsset = utils.applyResponseHeaders(base, '/assets/main.js');
      expect(plainAsset.headers.get('Cache-Control')).toBe(
        'public, max-age=86400, must-revalidate'
      );

      const documentAsset = utils.applyResponseHeaders(base, '/resume.pdf');
      expect(documentAsset.headers.get('Cache-Control')).toBe(
        'public, max-age=86400, must-revalidate'
      );

      const fallback = utils.applyResponseHeaders(base, '/projects');
      expect(fallback.headers.get('Cache-Control')).toBe('private, no-cache');

      for (const swPath of ['/sw.js', '/en/sw.js']) {
        const swRes = utils.applyResponseHeaders(base, swPath);
        expect(swRes.headers.get('Cache-Control')).toBe('max-age=0, must-revalidate');
      }

      for (const mcpPath of ['/job/mcp', '/job/mcp/']) {
        const mcpRes = utils.applyResponseHeaders(new Response('{}'), mcpPath);
        expect(mcpRes.headers.get('Cache-Control')).toBe('no-store');
      }

      for (const metaPath of ['/robots.txt', '/manifest.json', '/sitemap.xml']) {
        const metaRes = utils.applyResponseHeaders(base, metaPath);
        expect(metaRes.headers.get('Cache-Control')).toBe('public, max-age=86400, must-revalidate');
      }

      const redirectRes = utils.applyResponseHeaders(
        new Response(null, { status: 301, headers: { Location: '/' } }),
        '/ko/'
      );
      expect(redirectRes.headers.get('Cache-Control')).toBe(
        'public, max-age=86400, must-revalidate'
      );

      for (const [status, pathname] of [
        [404, '/missing.png'],
        [404, '/missing.abcdef12.js'],
        [404, '/missing-page'],
        [401, '/metrics'],
        [500, '/assets/main.js'],
      ]) {
        const errRes = utils.applyResponseHeaders(new Response('err', { status }), pathname);
        expect(errRes.headers.get('Cache-Control')).toBe('no-cache, no-store, must-revalidate');
      }
    });
  });

  describe('profile sync aliases (Service Binding proxy)', () => {
    test('builds profile-sync request with default platforms when input is invalid', async () => {
      const request = new Request('https://resume.jclee.me/api/automation/resume-update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{invalid-json',
      });

      const proxied = await utils.createSingleWorkerProfileSyncRequest(request);
      const body = await proxied.json();

      expect(proxied.method).toBe('POST');
      expect(new URL(proxied.url).pathname).toBe('/api/automation/profile-sync');
      expect(body.platforms).toEqual(['wanted', 'jobkorea']);
      expect(proxied.headers.get('Content-Type')).toBe('application/json');
    });

    test('preserves explicit platforms when provided', async () => {
      const request = new Request('https://resume.jclee.me/api/automation/resume-update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platforms: ['wanted'], force: true }),
      });

      const proxied = await utils.createSingleWorkerProfileSyncRequest(request);
      const body = await proxied.json();

      expect(body.platforms).toEqual(['wanted']);
      expect(body.force).toBe(true);
    });

    test('creates status request and trigger helpers work as expected', () => {
      const request = new Request('https://resume.jclee.me/api/automation/resume-update/abc123', {
        method: 'GET',
      });

      const statusReq = utils.createSingleWorkerProfileSyncStatusRequest(request, 'abc123');
      expect(statusReq.method).toBe('GET');
      expect(new URL(statusReq.url).pathname).toBe('/api/automation/profile-sync/abc123');

      expect(utils.isSingleWorkerProfileSyncTrigger('/api/automation/resume-update', 'POST')).toBe(
        true
      );
      expect(utils.isSingleWorkerProfileSyncTrigger('/api/automation/resume-update', 'GET')).toBe(
        false
      );

      expect(
        utils.getSingleWorkerProfileSyncStatusId('/api/automation/resume-update/abc123', 'GET')
      ).toBe('abc123');
      expect(
        utils.getSingleWorkerProfileSyncStatusId('/api/automation/resume-update/abc123', 'POST')
      ).toBeNull();
      expect(
        utils.getSingleWorkerProfileSyncStatusId('/api/automation/resume-update', 'GET')
      ).toBeNull();
    });
  });

  describe('constants', () => {
    test('exposes expected constants used by router', () => {
      expect(utils.DEFAULT_LANGUAGE).toBe('ko');
      expect(utils.JOB_ROUTE_PREFIX).toBe('/job');
      // LAST_MODIFIED is now dynamic (computed at module load time)
      expect(typeof utils.LAST_MODIFIED).toBe('string');
      expect(utils.LAST_MODIFIED).toMatch(/^\w{3}, \d{2} \w{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/);
      // SITEMAP_ETAG is now dynamic (unique per deployment)
      expect(typeof utils.SITEMAP_ETAG).toBe('string');
      expect(utils.SITEMAP_ETAG).toMatch(/^W\/"resume-sitemap-\d+"$/);
      expect(utils.LOCALE_ROUTES.has('/')).toBe(true);
      expect(utils.LOCALE_ROUTES.has('/en')).toBe(true);
      expect(utils.SITEMAP_XML).toContain('<urlset');
      expect(utils.SITEMAP_XML).toContain('<loc>https://resume.jclee.me/</loc>');
      expect(utils.SITEMAP_XML).toContain(
        '<loc>https://resume.jclee.me/cases/security-operations/</loc>'
      );
      expect(utils.SITEMAP_XML).toContain(
        '<loc>https://resume.jclee.me/en/cases/finance-contract/</loc>'
      );
    });
  });
});
