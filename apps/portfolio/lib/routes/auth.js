/**
 * Worker API route generators.
 * Extracted from generate-worker.js template literal.
 * @param {{ allowedEmailsJson: string }} opts - Build-time interpolation values
 * @returns {string}
 */
function generateAuthRoutes(opts) {
  return `
      // AUTHENTICATION ENDPOINTS
      // ============================================================
      
      if (url.pathname === '/api/auth/google' && request.method === 'POST') {
        try {
          if (!hasJsonContentType(request)) {
            return new Response(JSON.stringify({ error: 'Content-Type must be application/json' }), {
              status: 415,
              headers: {
                ...applyNonceToHeaders(SECURITY_HEADERS, ''),
                ...rateLimitHeaders,
                ...corsHeaders,
                'Content-Type': 'application/json'
              }
            });
          }

          const body = await request.json();
          const expectedClientId = (typeof env !== 'undefined' && env.GOOGLE_CLIENT_ID) || '';
          if (!expectedClientId) {
            return new Response(JSON.stringify({ error: 'Server misconfigured: GOOGLE_CLIENT_ID missing' }), {
              status: 503,
              headers: {
                ...applyNonceToHeaders(SECURITY_HEADERS, ''),
                ...rateLimitHeaders,
                ...corsHeaders,
                'Content-Type': 'application/json'
              }
            });
          }
          const payload = await verifyGoogleToken(body.credential, expectedClientId);
          const email = payload.email;
          const allowedEmails = ${opts.allowedEmailsJson};

          if (allowedEmails.length > 0 && allowedEmails.includes(email)) {
            const sessionObj = { email, expires: Date.now() + 24 * 60 * 60 * 1000 };
            const sessionJson = JSON.stringify(sessionObj);
            const payloadB64 = btoa(sessionJson);
            
            const secret = (typeof env !== 'undefined' && env.SIGNING_SECRET);
            if (!secret) {
              return new Response(JSON.stringify({ error: "Server misconfigured" }), {
                status: 503,
                headers: {
                  ...applyNonceToHeaders(SECURITY_HEADERS, ''),
                  ...rateLimitHeaders,
                  ...corsHeaders,
                  'Content-Type': 'application/json'
                }
              });
            }
            const signature = await signMessage(payloadB64, secret);
            
            // Cookie format: payload.signature
            const sessionValue = \`\${payloadB64}.\${signature}\`;
            const cookieValue = \`dashboard_session=\${sessionValue}; Path=/; HttpOnly; SameSite=Strict; Secure\`;
            
            metrics.requests_success++;
            return new Response(JSON.stringify({ success: true, email }), {
              headers: { 
                ...applyNonceToHeaders(SECURITY_HEADERS, ''),
                ...rateLimitHeaders,
                ...corsHeaders,
                'Content-Type': 'application/json',
                'Set-Cookie': cookieValue
              }
            });
          } else {
            return new Response(JSON.stringify({ error: "Unauthorized email" }), {
              status: 403,
              headers: {
                ...applyNonceToHeaders(SECURITY_HEADERS, ''),
                ...rateLimitHeaders,
                ...corsHeaders,
                'Content-Type': 'application/json'
              }
            });
          }
        } catch (e) {
          return new Response(JSON.stringify({ error: "Invalid token" }), {
            status: 401,
            headers: {
              ...applyNonceToHeaders(SECURITY_HEADERS, ''),
              ...rateLimitHeaders,
              ...corsHeaders,
              'Content-Type': 'application/json'
            }
          });
        }
      }

      if (url.pathname === '/api/auth/status') {
        const session = await verifySession(request, env);
        metrics.requests_success++;
        return new Response(JSON.stringify({ 
          authenticated: !!session, 
          user: session ? session.email : null 
        }), {
          headers: {
            ...applyNonceToHeaders(SECURITY_HEADERS, ''),
            ...rateLimitHeaders,
            ...corsHeaders,
            'Content-Type': 'application/json'
          }
        });
      }`;
}

/**
 * @returns {string}
 */
function generateControlRoutes() {
  return `
      // AUTOMATION CONTROL ENDPOINT (REMOTE CONTROL)
      // ============================================================

      if (url.pathname === '/api/ai/run-system' && request.method === 'POST') {
        const session = await verifySession(request, env);
        if (!session) {
          return new Response(JSON.stringify({ error: "Unauthorized" }), {
            status: 401,
            headers: {
              ...applyNonceToHeaders(SECURITY_HEADERS, ''),
              ...rateLimitHeaders,
              ...corsHeaders,
              'Content-Type': 'application/json'
            }
          });
        }

        try {
          if (!hasJsonContentType(request)) {
            return new Response(JSON.stringify({ error: 'Content-Type must be application/json' }), {
              status: 415,
              headers: {
                ...applyNonceToHeaders(SECURITY_HEADERS, ''),
                ...rateLimitHeaders,
                ...corsHeaders,
                'Content-Type': 'application/json'
              }
            });
          }

          const body = await request.json();
          const webhookBase = (typeof env !== 'undefined' && env.AUTOMATION_WEBHOOK_BASE) || '';
          if (!webhookBase) {
            return new Response(JSON.stringify({ error: 'Automation webhook is not configured' }), {
              status: 503,
              headers: {
                ...applyNonceToHeaders(SECURITY_HEADERS, ''),
                ...rateLimitHeaders,
                ...corsHeaders,
                'Content-Type': 'application/json'
              }
            });
          }

          const webhookToken = (typeof env !== 'undefined' && env.AUTOMATION_WEBHOOK_TOKEN) || '';
          const webhookHeaders = { 'Content-Type': 'application/json' };
          if (webhookToken) {
            webhookHeaders.Authorization = \`Bearer \${webhookToken}\`;
          }
          const automationResponse = await fetch(\`\${webhookBase}/auto-apply-trigger\`, {
            method: 'POST',
            headers: webhookHeaders,
            body: JSON.stringify({
              ...body,
              user: session.email,
              source: 'dashboard-worker' 
            })
          });

          if (automationResponse.ok) {
             metrics.requests_success++;
             return new Response(JSON.stringify({ success: true, message: "Automation triggered" }), {
              headers: {
                ...applyNonceToHeaders(SECURITY_HEADERS, ''),
                ...rateLimitHeaders,
                ...corsHeaders,
                'Content-Type': 'application/json'
              }
            });
          } else {
            throw new Error(\`Automation webhook error: \${automationResponse.status}\`);
          }
        } catch (e) {
          console.error('[auth] run-system failed:', e instanceof Error ? e.message : String(e));
          return new Response(JSON.stringify({ error: 'Internal server error' }), {
            status: 500,
            headers: {
              ...applyNonceToHeaders(SECURITY_HEADERS, ''),
              ...rateLimitHeaders,
              ...corsHeaders,
              'Content-Type': 'application/json'
            }
          });
        }
      }`;
}

module.exports = {
  generateAuthRoutes,
  generateControlRoutes,
};
