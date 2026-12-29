'use strict';

/**
 * Generate 404 handler.
 * Lines 1052-1061 of original template.
 */
function generateFaviconRedirect() {
  return `
      if (url.pathname === '/favicon.ico') {
        return Response.redirect(new URL('/assets/favicon.svg', request.url).toString(), 308);
      }`;
}

/**
 * Generate 404 handler.
 * Lines 1052-1061 of original template.
 */
function generate404() {
  return `
      // 404 Not Found
      metrics.requests_error++;
      const accept = (request.headers.get('Accept') || '').toLowerCase();
      const acceptsHtml = !accept || accept.includes('text/html') || accept.includes('*/*');
      const isPageRequest = (request.method === 'GET' || request.method === 'HEAD') &&
        acceptsHtml &&
        !/^\\/(?:api|assets|fonts)(?:\\/|$)/.test(url.pathname) &&
        !/\\.[^/]+$/.test(url.pathname);
      if (!isPageRequest) {
        return new Response(request.method === 'HEAD' ? null : 'Not Found', {
          status: 404,
          headers: {
            ...STATIC_SECURITY_HEADERS,
            ...rateLimitHeaders,
            'Content-Type': 'text/plain',
            ...CACHE_POLICIES.api
          }
        });
      }
      const nonce = typeof generateCspNonce === 'function' ? generateCspNonce() : '';
      const fontStyle = typeof PORTFOLIO_FONT_STYLE === 'undefined' ? '' : PORTFOLIO_FONT_STYLE;
      const standaloneStyle =
        typeof PORTFOLIO_STANDALONE_STYLE === 'undefined' ? '' : PORTFOLIO_STANDALONE_STYLE;
      const notFoundHtml = \`<!doctype html>
<html lang="ko" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="dark">
  <meta name="theme-color" content="#0f1115">
  <meta name="robots" content="noindex">
  <link rel="icon" type="image/svg+xml" href="/assets/favicon.svg">
  <title>404 Not Found · 페이지를 찾을 수 없습니다</title>
  \${fontStyle}\${standaloneStyle}
</head>
<body>
  <main class="not-found page-shell">
    <section class="not-found__card" aria-labelledby="not-found-title">
      <h1 id="not-found-title" class="not-found__title">404</h1>
      <p class="not-found__message">페이지를 찾을 수 없습니다 · Page not found · ページが見つかりません</p>
      <nav class="not-found__actions" aria-label="Language">
        <a href="/" class="link-subtle link-subtle--primary">포트폴리오 홈</a>
        <a href="/en/" class="link-subtle">English</a>
        <a href="/ja/" class="link-subtle">日本語</a>
      </nav>
    </section>
  </main>
</body>
</html>\`;
      return new Response(request.method === 'HEAD' ? null : notFoundHtml, {
        status: 404,
        headers: {
          ...applyNonceToHeaders(SECURITY_HEADERS, nonce),
          ...rateLimitHeaders,
          'Content-Type': 'text/html; charset=utf-8',
          ...CACHE_POLICIES.api
        }
      });`;
}

module.exports = { generate404, generateFaviconRedirect };
