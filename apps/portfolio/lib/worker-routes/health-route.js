'use strict';

/**
 * Generate health check route.
 * Lines 669-712 of original template.
 * @param {Object} opts
 * @param {string} opts.version - Build-time VERSION
 * @param {string} opts.deployedAt - Build-time deployedAt
 * @param {string} [opts.gitSha] - Build-time git SHA for post-deploy
 *   code-reflection verification. Defaults to 'unknown'.
 */
function generateHealthRoute(opts) {
  const gitSha = opts.gitSha || 'unknown';
  return `
      if (url.pathname === '/health') {
        const uptime = Math.floor((Date.now() - metrics.worker_start_time) / 1000);
        const session =
          typeof verifySession === 'function' ? await verifySession(request, env) : null;

        const bindings = { d1: { healthy: false }, kv: { healthy: false } };
        try {
          const d1Start = Date.now();
          await env.JOB_DB.prepare('SELECT 1 AS ok').first();
          bindings.d1 = session
            ? { healthy: true, latency_ms: Date.now() - d1Start }
            : { healthy: true };
        } catch {
          bindings.d1 = { healthy: false };
        }
        try {
          const kvStart = Date.now();
          await env.SESSIONS.get('pf:health:check');
          bindings.kv = session
            ? { healthy: true, latency_ms: Date.now() - kvStart }
            : { healthy: true };
        } catch {
          bindings.kv = { healthy: false };
        }

        const allHealthy = bindings.d1.healthy && bindings.kv.healthy;
        const health = {
          status: allHealthy ? 'healthy' : 'degraded',
          version: '${opts.version}',
          deployed_at: '${opts.deployedAt}',
          git_sha: '${gitSha}',
          bindings,
          ...(session
            ? {
                uptime_seconds: uptime,
                metrics: {
                  requests_total: metrics.requests_total,
                  requests_success: metrics.requests_success,
                  requests_error: metrics.requests_error,
                  vitals_received: metrics.vitals_received,
                },
              }
            : {}),
        };

        metrics.requests_success++;
        return new Response(JSON.stringify(health, null, 2), {
          headers: {
            ...applyNonceToHeaders(SECURITY_HEADERS, ""),
            ...rateLimitHeaders,
            'Content-Type': 'application/json',
            'X-Robots-Tag': 'noindex, nofollow',
            ...CACHE_POLICIES.api
          }
        });
      }

      // Sanitized PUBLIC status for the on-page observability widget. Unlike
      // /health (used by monitoring), this deliberately omits raw uptime,
      // binding latency, error messages, and request counters so no operational
      // telemetry leaks to anonymous visitors.
      if (url.pathname === '/api/status') {
        const bindings = { d1: { healthy: false }, kv: { healthy: false } };
        try {
          await env.JOB_DB.prepare('SELECT 1 AS ok').first();
          bindings.d1 = { healthy: true };
        } catch (e) {
          bindings.d1 = { healthy: false };
        }
        try {
          await env.SESSIONS.get('pf:health:check');
          bindings.kv = { healthy: true };
        } catch (e) {
          bindings.kv = { healthy: false };
        }
        const allHealthy = bindings.d1.healthy && bindings.kv.healthy;
        const status = {
          status: allHealthy ? 'healthy' : 'degraded',
          version: '${opts.version}',
          git_sha: '${gitSha}',
          bindings
        };
        metrics.requests_success++;
        return new Response(JSON.stringify(status), {
          headers: {
            ...applyNonceToHeaders(SECURITY_HEADERS, ""),
            ...rateLimitHeaders,
            'Content-Type': 'application/json',
            'X-Robots-Tag': 'noindex, nofollow',
            ...CACHE_POLICIES.api
          }
        });
      }`;
}

module.exports = { generateHealthRoute };
