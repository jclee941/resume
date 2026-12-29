/**
 * Unit tests for apps/portfolio/lib/security-headers.js
 */

const {
  generateSecurityHeaders,
  generateStaticSecurityHeaders,
  getCacheHeaders,
  CACHE_STRATEGIES,
  CSP_NONCE_PLACEHOLDER,
} = require('../../../../apps/portfolio/lib/security-headers');

describe('Security Headers Module', () => {
  describe('CACHE_STRATEGIES', () => {
    test('should have HTML strategy', () => {
      expect(CACHE_STRATEGIES.HTML).toBe('public, max-age=3600, must-revalidate');
    });

    test('should have STATIC strategy', () => {
      expect(CACHE_STRATEGIES.STATIC).toBe('public, max-age=31536000, immutable');
    });

    test('should have DOCUMENT strategy', () => {
      expect(CACHE_STRATEGIES.DOCUMENT).toBe('public, max-age=86400');
    });

    test('should have API strategy', () => {
      expect(CACHE_STRATEGIES.API).toBe('no-cache, no-store, must-revalidate');
    });

    test('should have SW strategy', () => {
      expect(CACHE_STRATEGIES.SW).toBe('max-age=0, must-revalidate');
    });
  });

  describe('CSP_NONCE_PLACEHOLDER', () => {
    test('should expose stable placeholder string', () => {
      expect(CSP_NONCE_PLACEHOLDER).toBe('__CSP_NONCE__');
    });
  });

  describe('generateSecurityHeaders', () => {
    test('uses CSP_NONCE_PLACEHOLDER by default', () => {
      const headers = generateSecurityHeaders([]);
      expect(headers['Content-Security-Policy']).toContain(`'nonce-${CSP_NONCE_PLACEHOLDER}'`);
      expect(headers['Content-Security-Policy']).toContain("'strict-dynamic'");
    });

    test('substitutes provided nonce in script-src and script-src-elem', () => {
      const headers = generateSecurityHeaders([], { nonce: 'abc123XYZ' });
      const csp = headers['Content-Security-Policy'];
      expect(csp).toContain("'nonce-abc123XYZ'");
      expect(csp).not.toContain('__CSP_NONCE__');
      expect(csp).toMatch(/script-src [^;]*'nonce-abc123XYZ'/);
      expect(csp).toMatch(/script-src-elem [^;]*'nonce-abc123XYZ'/);
    });

    test('includes provided style hashes', () => {
      const styleHashes = ["'sha256-def456'"];
      const headers = generateSecurityHeaders(styleHashes);
      expect(headers['Content-Security-Policy']).toContain("'sha256-def456'");
    });

    test('includes baseline security headers', () => {
      const headers = generateSecurityHeaders([]);
      expect(headers['Strict-Transport-Security']).toContain('max-age=63072000');
      expect(headers['X-Content-Type-Options']).toBe('nosniff');
      expect(headers['X-Frame-Options']).toBe('DENY');
      expect(headers['X-XSS-Protection']).toBe('0');
      expect(headers['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    });

    test('does not embed legacy Cloudflare script hash allowlist', () => {
      const headers = generateSecurityHeaders([]);
      expect(headers['Content-Security-Policy']).not.toContain('sha256-ejv3KuWsiHLmQk4H');
      expect(headers['Content-Security-Policy']).not.toContain('sha256-4cHQiB5K6cfR3bRbK3RY');
    });

    test('uses HTML cache strategy by default', () => {
      const headers = generateSecurityHeaders([]);
      expect(headers['Cache-Control']).toBe(CACHE_STRATEGIES.HTML);
    });

    test('includes Permissions-Policy', () => {
      const headers = generateSecurityHeaders([]);
      expect(headers['Permissions-Policy']).toContain('camera=()');
      expect(headers['Permissions-Policy']).toContain('microphone=()');
      expect(headers['Permissions-Policy']).toContain('geolocation=()');
    });

    test('includes modern cross-origin hardening headers', () => {
      const headers = generateSecurityHeaders([]);
      expect(headers['Cross-Origin-Opener-Policy']).toBe('same-origin');
      expect(headers['Cross-Origin-Resource-Policy']).toBe('same-origin');
      expect(headers['Origin-Agent-Cluster']).toBe('?1');
    });

    test('portfolio restricts framing and excludes Google Identity scripts', () => {
      const headers = generateSecurityHeaders([]);
      expect(headers['Content-Security-Policy']).toContain("frame-src 'none'");
      expect(headers['Content-Security-Policy']).not.toContain('https://grafana.jclee.me');
      expect(headers['Content-Security-Policy']).not.toContain('https://accounts.google.com');
    });

    test('dashboard keeps its separate Google Identity script allowance', async () => {
      const { serveStatic } = await import('../../../../apps/job-dashboard/src/views/dashboard.js');
      const response = await serveStatic('/dashboard');
      expect(response.headers.get('Content-Security-Policy')).toMatch(
        /script-src [^;]*https:\/\/accounts\.google\.com/
      );
    });

    test('allows the configured Google Analytics collection origin', () => {
      const csp = generateSecurityHeaders([])['Content-Security-Policy'];
      const connectSrc = csp.split('; ').find((directive) => directive.startsWith('connect-src '));

      expect(connectSrc).toContain('https://www.google-analytics.com');
      expect(connectSrc).toContain('https://cloudflareinsights.com');
    });

    test('portfolio connect-src omits the Google sign-in endpoints it never calls', () => {
      const csp = generateSecurityHeaders([])['Content-Security-Policy'];
      const connectSrc = csp.split('; ').find((directive) => directive.startsWith('connect-src '));

      expect(connectSrc).not.toContain('https://www.google.com');
      expect(connectSrc).not.toContain('https://oauth2.googleapis.com');
    });

    test('allows data: URIs in img-src for inline noise SVG', () => {
      const headers = generateSecurityHeaders([]);
      expect(headers['Content-Security-Policy']).toContain("img-src 'self' https: data:");
    });

    test('declares a modern Reporting-Endpoints collector', () => {
      const headers = generateSecurityHeaders([]);
      expect(headers['Reporting-Endpoints']).toMatch(/csp="[^"]*\/api\/csp-violation"/);
    });

    test('CSP uses modern report-to while keeping report-uri fallback', () => {
      const csp = generateSecurityHeaders([])['Content-Security-Policy'];
      expect(csp).toContain('report-to csp');
      expect(csp).toContain('report-uri /api/csp-violation');
    });

    test('ships Trusted Types in report-only (not enforced)', () => {
      const headers = generateSecurityHeaders([]);
      const ro = headers['Content-Security-Policy-Report-Only'];
      expect(ro).toContain("require-trusted-types-for 'script'");
      expect(ro).toContain('trusted-types resume-script-url');
      // Must NOT be enforced in the main CSP (would break the terminal DOM).
      expect(headers['Content-Security-Policy']).not.toContain('require-trusted-types-for');
    });

    test('monitors cross-origin embedder isolation via report-only COEP without duplicating enforced COOP', () => {
      const headers = generateSecurityHeaders([]);
      expect(headers['Cross-Origin-Embedder-Policy-Report-Only']).toContain('require-corp');
      // Enforced COEP would break GTM / Cloudflare Insights embeds.
      expect(headers['Cross-Origin-Embedder-Policy']).toBeUndefined();
      // COOP is already enforced as same-origin; avoid redundant report-only duplication.
      expect(headers['Cross-Origin-Opener-Policy-Report-Only']).toBeUndefined();
    });
  });

  describe('generateStaticSecurityHeaders', () => {
    test('returns clean baseline headers without HTML CSP or Permissions-Policy bloat', () => {
      const headers = generateStaticSecurityHeaders();
      expect(headers['Strict-Transport-Security']).toContain('max-age=63072000');
      expect(headers['X-Content-Type-Options']).toBe('nosniff');
      expect(headers['X-Frame-Options']).toBe('DENY');
      expect(headers['Cross-Origin-Resource-Policy']).toBe('same-origin');
      expect(headers['Content-Security-Policy']).toBeUndefined();
      expect(headers['Permissions-Policy']).toBeUndefined();
    });

    test('supports cross-origin CORP for public social preview images', () => {
      const headers = generateStaticSecurityHeaders({ corp: 'cross-origin' });
      expect(headers['Cross-Origin-Resource-Policy']).toBe('cross-origin');
    });
  });

  describe('getCacheHeaders', () => {
    test('should return HTML cache headers for HTML type', () => {
      const headers = getCacheHeaders('HTML');
      expect(headers['Cache-Control']).toBe(CACHE_STRATEGIES.HTML);
    });

    test('should return STATIC cache headers for STATIC type', () => {
      const headers = getCacheHeaders('STATIC');
      expect(headers['Cache-Control']).toBe(CACHE_STRATEGIES.STATIC);
    });

    test('should return DOCUMENT cache headers for DOCUMENT type', () => {
      const headers = getCacheHeaders('DOCUMENT');
      expect(headers['Cache-Control']).toBe(CACHE_STRATEGIES.DOCUMENT);
    });

    test('should return API cache headers for API type', () => {
      const headers = getCacheHeaders('API');
      expect(headers['Cache-Control']).toBe(CACHE_STRATEGIES.API);
    });

    test('should return SW cache headers for SW type', () => {
      const headers = getCacheHeaders('SW');
      expect(headers['Cache-Control']).toBe(CACHE_STRATEGIES.SW);
    });

    test('should fallback to HTML for unknown type', () => {
      const headers = getCacheHeaders('UNKNOWN');
      expect(headers['Cache-Control']).toBe(CACHE_STRATEGIES.HTML);
    });
  });
});
