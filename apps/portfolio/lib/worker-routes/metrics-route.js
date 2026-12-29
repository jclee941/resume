'use strict';

/**
 * Generate Prometheus metrics route.
 * Lines 714-723 of original template.
 */
function generateMetricsRoute() {
  return `
      if (url.pathname === '/metrics') {
        const expectedMetricsToken =
          typeof env !== 'undefined' && typeof env?.METRICS_TOKEN === 'string' && env.METRICS_TOKEN.length > 0
            ? env.METRICS_TOKEN
            : '';
        const authHeader = request.headers.get('Authorization') || '';
        const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
        let tokenAuthorized = false;
        if (expectedMetricsToken && bearerToken) {
          const encoder = new TextEncoder();
          const expectedBytes = encoder.encode(expectedMetricsToken);
          const actualBytes = encoder.encode(bearerToken);
          let diff = expectedBytes.length ^ actualBytes.length;
          const maxLen = Math.max(expectedBytes.length, actualBytes.length);
          for (let i = 0; i < maxLen; i++) {
            diff |= (expectedBytes[i] || 0) ^ (actualBytes[i] || 0);
          }
          tokenAuthorized = diff === 0;
        }
        const session = tokenAuthorized
          ? { role: 'scraper' }
          : typeof verifySession === 'function'
            ? await verifySession(request, env)
            : null;
        if (!session) {
          return new Response(JSON.stringify({ error: 'Unauthorized' }), {
            status: 401,
            headers: {
              ...STATIC_SECURITY_HEADERS,
              ...rateLimitHeaders,
              'Content-Type': 'application/json',
              'X-Robots-Tag': 'noindex, nofollow',
              ...CACHE_POLICIES.api
            }
          });
        }
        metrics.requests_success++;
        return new Response(generateMetrics(metrics), {
          headers: {
            ...STATIC_SECURITY_HEADERS,
            ...rateLimitHeaders,
            'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
            'X-Robots-Tag': 'noindex, nofollow',
            ...CACHE_POLICIES.api
          }
        });
      }`;
}

module.exports = { generateMetricsRoute };
