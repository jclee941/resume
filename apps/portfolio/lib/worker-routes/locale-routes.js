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
        headers.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
        headers.set('X-Content-Type-Options', 'nosniff');
        headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
        headers.set('Cross-Origin-Resource-Policy', 'same-origin');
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
        const redirectHeaders = { ...applyNonceToHeaders(SECURITY_HEADERS, '') };
        delete redirectHeaders['Content-Type'];
        return new Response(null, {
          status: 301,
          headers: {
            ...redirectHeaders,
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
        const style = typeof PORTFOLIO_STYLE === 'undefined' ? '' : PORTFOLIO_STYLE;
        const page = CASE_PAGES[url.pathname].replace('</head>', () => fontStyle + style + '</head>');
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
        const redirectHeaders = { ...applyNonceToHeaders(SECURITY_HEADERS, '') };
        delete redirectHeaders['Content-Type'];
        return new Response(null, {
          status: 301,
          headers: {
            ...redirectHeaders,
            ...rateLimitHeaders,
            'Cache-Control': 'public, max-age=86400, must-revalidate',
            Location: '/' + url.search,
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
      if (url.pathname === '/ja/' || url.pathname === '/ja') {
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
      if (url.pathname === '/en/' || url.pathname === '/en') {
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
