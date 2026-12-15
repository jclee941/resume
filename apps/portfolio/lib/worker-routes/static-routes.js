'use strict';

/**
 * Generate static file routes (manifest, sw, main.js).
 * Lines 637-667 of original template.
 */
function generateStaticRoutes() {
  return `
      if (
        url.pathname === '/manifest.json' ||
        url.pathname === '/manifest_en.json' ||
        url.pathname === '/manifest_ja.json'
      ) {
        const manifestContent =
          url.pathname === '/manifest_en.json'
            ? MANIFEST_EN_JSON
            : url.pathname === '/manifest_ja.json'
              ? MANIFEST_JA_JSON
              : MANIFEST_JSON;
        metrics.requests_success++;
        return new Response(manifestContent, {
          headers: {
            ...applyNonceToHeaders(SECURITY_HEADERS, ""),
            ...CACHE_POLICIES.static,
            ...rateLimitHeaders,
            'Content-Type': 'application/json'
          }
        });
      }

      if (
        url.pathname === '/resume-data.json' ||
        url.pathname === '/en/resume-data.json' ||
        url.pathname === '/ja/resume-data.json'
      ) {
        const resumeDataContent = url.pathname.startsWith('/en/')
          ? RESUME_DATA_EN_JSON
          : url.pathname.startsWith('/ja/')
            ? RESUME_DATA_JA_JSON
            : RESUME_DATA_JSON;
        metrics.requests_success++;
        return new Response(resumeDataContent, {
          headers: {
            ...applyNonceToHeaders(SECURITY_HEADERS, ""),
            ...CACHE_POLICIES.static,
            ...rateLimitHeaders,
            'Content-Type': 'application/json'
          }
        });
      }

      if (url.pathname === '/sw.js' || url.pathname === '/en/sw.js') {
        metrics.requests_success++;
        return new Response(SERVICE_WORKER, {
          headers: {
            ...applyNonceToHeaders(SECURITY_HEADERS, ""),
            'Cache-Control': 'max-age=0, must-revalidate',
            ...rateLimitHeaders,
            'Content-Type': 'application/javascript',
            'Service-Worker-Allowed': '/'
          }
        });
      }

      if (url.pathname === '/main.js') {
        metrics.requests_success++;
        return new Response(MAIN_JS, {
          headers: {
            ...applyNonceToHeaders(SECURITY_HEADERS, ""),
            ...CACHE_POLICIES.static,
            ...rateLimitHeaders,
            'Content-Type': 'application/javascript'
          }
        });
      }`;
}

module.exports = { generateStaticRoutes };
