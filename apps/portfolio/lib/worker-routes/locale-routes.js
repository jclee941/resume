'use strict';

/**
 * Generate localized page routes.
 * Lines 485-520 of original template.
 */
function generatePageRoutes() {
  return `
      // Static Assets (Fonts, etc.)
      if (url.pathname.startsWith('/assets/') && env.ASSETS) {
        const assetPath = url.pathname.replace('/assets/', '/');
        const assetUrl = new URL(assetPath, request.url);
        const assetResponse = await env.ASSETS.fetch(new Request(assetUrl, request));
        const headers = new Headers(assetResponse.headers);
        Object.entries(CACHE_POLICIES.static).forEach(([name, value]) => headers.set(name, value));
        Object.entries(rateLimitHeaders).forEach(([name, value]) => headers.set(name, value));
        const assetSecurityHeaders = url.pathname.startsWith('/assets/social/')
          ? SOCIAL_SECURITY_HEADERS
          : STATIC_SECURITY_HEADERS;
        Object.entries(assetSecurityHeaders).forEach(([name, value]) => headers.set(name, value));
        if (url.pathname.toLowerCase().endsWith('.svg')) {
          headers.set('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
        }
        return new Response(assetResponse.body, {
          status: assetResponse.status,
          statusText: assetResponse.statusText,
          headers,
        });
      }

       // Routing
      if (
        (request.method === 'GET' || request.method === 'HEAD') &&
        typeof CASE_PAGES !== 'undefined' &&
        !url.pathname.endsWith('/') &&
        Object.hasOwn(CASE_PAGES, url.pathname + '/')
      ) {
        return new Response(null, {
          status: 301,
          headers: {
            ...STATIC_SECURITY_HEADERS,
            ...rateLimitHeaders,
            'Cache-Control': 'public, max-age=86400, must-revalidate',
            Location: url.pathname + '/' + url.search,
          },
        });
      }

      if ((request.method === 'GET' || request.method === 'HEAD') &&
          typeof CASE_PAGES !== 'undefined' && Object.hasOwn(CASE_PAGES, url.pathname)) {
        const nonce = generateCspNonce();
        const locale = url.pathname.startsWith('/cases/') ? 'ko' : url.pathname.split('/')[1];
        const fontStyle = typeof PORTFOLIO_FONT_STYLE === 'undefined' ? '' : PORTFOLIO_FONT_STYLE;
        const style =
          typeof PORTFOLIO_STANDALONE_STYLE !== 'undefined' && PORTFOLIO_STANDALONE_STYLE
            ? PORTFOLIO_STANDALONE_STYLE
            : typeof PORTFOLIO_STYLE === 'undefined'
              ? ''
              : PORTFOLIO_STYLE;
        const page = CASE_PAGES[url.pathname].replace('</head>', () => fontStyle + style + '</head>');
        metrics.requests_success++;
        if (typeof recordDuration === 'function') recordDuration(Date.now() - startTime);
        return new Response(request.method === 'HEAD' ? null : page, {
          headers: {
            ...applyNonceToHeaders(SECURITY_HEADERS, nonce),
            ...CACHE_POLICIES.html,
            ...rateLimitHeaders,
            'Content-Type': 'text/html;charset=UTF-8',
            'Content-Language': locale,
          }
        });
      }

      if (
        (request.method === 'GET' || request.method === 'HEAD') &&
        (url.pathname === '/ko' || url.pathname === '/ko/')
      ) {
        return new Response(null, {
          status: 301,
          headers: {
            ...STATIC_SECURITY_HEADERS,
            ...rateLimitHeaders,
            'Cache-Control': 'public, max-age=86400, must-revalidate',
            Location: '/' + url.search,
          },
        });
      }

      if (
        (request.method === 'GET' || request.method === 'HEAD') &&
        (url.pathname === '/en' || url.pathname === '/ja')
      ) {
        return new Response(null, {
          status: 301,
          headers: {
            ...STATIC_SECURITY_HEADERS,
            ...rateLimitHeaders,
            'Cache-Control': 'public, max-age=86400, must-revalidate',
            Location: url.pathname + '/' + url.search,
          },
        });
      }

      if (url.pathname === '/') {
        const nonce = generateCspNonce();
        const response = new Response(applyNonceToHtml(INDEX_HTML, nonce), {
          headers: {
            ...applyNonceToHeaders(SECURITY_HEADERS, nonce),
            ...CACHE_POLICIES.html,
            ...rateLimitHeaders,
            'Content-Type': 'text/html;charset=UTF-8'
          }
        });
        metrics.requests_success++;
        if (typeof recordDuration === 'function') {
          recordDuration(Date.now() - startTime);
        } else {
          metrics.response_time_sum += (Date.now() - startTime);
        }

        return response;
      }

      // Japanese version route
      if (url.pathname === '/ja/') {
        const nonce = generateCspNonce();
        const response = new Response(applyNonceToHtml(INDEX_JA_HTML, nonce), {
          headers: {
            ...applyNonceToHeaders(SECURITY_HEADERS, nonce),
            ...CACHE_POLICIES.html,
            ...rateLimitHeaders,
            'Content-Type': 'text/html;charset=UTF-8'
          }
        });
        metrics.requests_success++;
        if (typeof recordDuration === 'function') {
          recordDuration(Date.now() - startTime);
        } else {
          metrics.response_time_sum += (Date.now() - startTime);
        }

        return response;
      }

      // English version route
      if (url.pathname === '/en/') {
        const nonce = generateCspNonce();
        const response = new Response(applyNonceToHtml(INDEX_EN_HTML, nonce), {
          headers: {
            ...applyNonceToHeaders(SECURITY_HEADERS, nonce),
            ...CACHE_POLICIES.html,
            ...rateLimitHeaders,
            'Content-Type': 'text/html;charset=UTF-8'
          }
        });
        metrics.requests_success++;
        if (typeof recordDuration === 'function') {
          recordDuration(Date.now() - startTime);
        } else {
          metrics.response_time_sum += (Date.now() - startTime);
        }

        return response;
      }`;
}

module.exports = { generatePageRoutes };
