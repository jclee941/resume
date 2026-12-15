const DEFAULT_ORIGINS = ['https://resume.jclee.me', 'http://localhost:3456'];

/**
 * @param {{ CORS_ALLOWED_ORIGINS?: string } | null | undefined} env
 * @returns {string[]}
 */
function getAllowedOrigins(env) {
  if (env?.CORS_ALLOWED_ORIGINS) {
    try {
      return JSON.parse(env.CORS_ALLOWED_ORIGINS);
    } catch {
      return env.CORS_ALLOWED_ORIGINS.split(',').map((s) => s.trim());
    }
  }
  return DEFAULT_ORIGINS;
}

/**
 * @param {Request | string} request
 * @param {{ CORS_ALLOWED_ORIGINS?: string } | null | undefined} env
 * @returns {Record<string, string>}
 */
export function corsHeaders(request, env) {
  const origin = request instanceof Request ? request.headers.get('Origin') : request;
  const allowedOrigins = getAllowedOrigins(env);

  // Deny by default - only return CORS headers for allowed origins
  if (!origin || !allowedOrigins.includes(origin)) {
    return {};
  }
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-CSRF-Token',
    'Access-Control-Allow-Credentials': 'true',
  };
}

/**
 * @param {Headers} headers
 */
function applySecurityHeaderDefaults(headers) {
  headers.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('X-XSS-Protection', '0');
  headers.set('Referrer-Policy', 'same-origin');
  headers.set(
    'Permissions-Policy',
    'accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()'
  );
  headers.set('Cache-Control', 'private, no-store');
}

/**
 * @param {Response} response
 * @returns {Response}
 */
export function addSecurityHeaders(response) {
  const headers = new Headers(response.headers);
  applySecurityHeaderDefaults(headers);
  return new Response(response.body, { status: response.status, headers });
}

/**
 * @param {Response} response
 * @param {Request | string} request
 * @param {{ CORS_ALLOWED_ORIGINS?: string } | null | undefined} env
 * @returns {Response}
 */
export function addCorsHeaders(response, request, env) {
  const headers = new Headers(response.headers);
  Object.entries(corsHeaders(request, env)).forEach(([key, value]) => {
    headers.set(key, value);
  });
  applySecurityHeaderDefaults(headers);
  return new Response(response.body, { status: response.status, headers });
}

/**
 * @param {unknown} data
 * @param {number} [status=200]
 * @returns {Response}
 */
export function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
