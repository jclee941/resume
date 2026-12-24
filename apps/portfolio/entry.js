import portfolioWorker from './worker.js';
// Single-worker consolidation per ADR 0009: import the job-dashboard worker in-process
// instead of via Service Binding. This is the one sanctioned cross-app import.
import jobWorker, {
  JobCrawlingWorkflow,
  ApplicationWorkflow,
  ResumeSyncWorkflow,
  DailyReportWorkflow,
  HealthCheckWorkflow,
  CleanupWorkflow,
  BrowserSessionDO,
  AtsRunnerContainer,
} from '../job-dashboard/src/index.js';
import {
  DEFAULT_LANGUAGE,
  JOB_ROUTE_PREFIX,
  LAST_MODIFIED,
  LOCALE_ROUTES,
  SITEMAP_ETAG,
  SITEMAP_XML,
  applyResponseHeaders,
  createSingleWorkerProfileSyncRequest,
  createSingleWorkerProfileSyncStatusRequest,
  detectRequestLanguage,
  getPortfolioTargetPath,
  getSingleWorkerProfileSyncStatusId,
  isHtmlResponse,
  isSingleWorkerProfileSyncTrigger,
  localizeHtmlResponse,
} from './lib/entry-router-utils.js';

// Re-export Workflow + Durable Object classes so wrangler can register them in the merged worker.
export {
  JobCrawlingWorkflow,
  ApplicationWorkflow,
  ResumeSyncWorkflow,
  DailyReportWorkflow,
  HealthCheckWorkflow,
  CleanupWorkflow,
  BrowserSessionDO,
  AtsRunnerContainer,
};

/**
 * The merged Worker hands every binding to the in-process dashboard, so entry
 * handlers take the same env/ctx the dashboard handlers declare.
 * @typedef {Parameters<typeof jobWorker.fetch>[1]} EntryEnv
 * @typedef {Parameters<typeof jobWorker.fetch>[2]} EntryContext
 * @typedef {{ message?: unknown } | null | undefined} ErrLike
 */

/**
 * @param {Request} request
 * @param {EntryEnv} env
 * @param {EntryContext} ctx
 * @param {string} pathname
 * @returns {Promise<Response>}
 */
async function fetchJobHandlerResponse(request, env, ctx, pathname) {
  // Job dashboard runs in-process (merged worker — no Service Binding needed).
  // The job worker's internal router strips the /job prefix itself.
  const response = await jobWorker.fetch(request, env, ctx);
  return applyResponseHeaders(response, pathname, {
    acceptEncoding: request.headers.get('Accept-Encoding'),
  });
}

const SITEMAP_SECURITY_HEADERS = {
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

/**
 * @param {string} pathname
 * @returns {boolean}
 */
function isJobRoute(pathname) {
  return pathname === JOB_ROUTE_PREFIX || pathname.startsWith(`${JOB_ROUTE_PREFIX}/`);
}

/**
 * @param {Request} request
 * @returns {boolean}
 */
function isFreshSitemapRequest(request) {
  if (request.headers.get('if-none-match') === SITEMAP_ETAG) {
    return true;
  }

  const ifModifiedSince = request.headers.get('if-modified-since');
  if (!ifModifiedSince) {
    return false;
  }

  const requestTimestamp = Date.parse(ifModifiedSince);
  const lastModifiedTimestamp = Date.parse(LAST_MODIFIED);
  return (
    Number.isFinite(requestTimestamp) &&
    Number.isFinite(lastModifiedTimestamp) &&
    requestTimestamp >= lastModifiedTimestamp
  );
}

export default {
  /**
   * @param {Request} request
   * @param {EntryEnv} env
   * @param {EntryContext} ctx
   * @returns {Promise<Response>}
   */
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const languageContext = detectRequestLanguage(request, url.pathname);
    const profileSyncStatusId = getSingleWorkerProfileSyncStatusId(url.pathname, request.method);
    let response;

    try {
      if (url.pathname === '/sitemap.xml') {
        if (isFreshSitemapRequest(request)) {
          response = new Response(null, {
            status: 304,
            headers: {
              ...SITEMAP_SECURITY_HEADERS,
              ETag: SITEMAP_ETAG,
              'Last-Modified': LAST_MODIFIED,
              'Cache-Control': 'public, max-age=86400, must-revalidate',
              Vary: 'Accept-Encoding',
            },
          });
        } else {
          response = new Response(SITEMAP_XML, {
            headers: {
              ...SITEMAP_SECURITY_HEADERS,
              'Content-Type': 'application/xml; charset=UTF-8',
              ETag: SITEMAP_ETAG,
              'Last-Modified': LAST_MODIFIED,
              'Cache-Control': 'public, max-age=86400, must-revalidate',
              Vary: 'Accept-Encoding',
            },
          });
        }
      } else if (isSingleWorkerProfileSyncTrigger(url.pathname, request.method)) {
        const syncRequest = await createSingleWorkerProfileSyncRequest(request);
        response = await fetchJobHandlerResponse(syncRequest, env, ctx, url.pathname);
      } else if (profileSyncStatusId) {
        const statusRequest = createSingleWorkerProfileSyncStatusRequest(
          request,
          profileSyncStatusId
        );
        response = await fetchJobHandlerResponse(statusRequest, env, ctx, url.pathname);
      } else if (isJobRoute(url.pathname)) {
        response = await fetchJobHandlerResponse(request, env, ctx, url.pathname);
      } else if (LOCALE_ROUTES.has(url.pathname)) {
        // Root '/' is always the Korean canonical page. Language is selected
        // explicitly via /en/ and /ja/, never by Accept-Language negotiation,
        // so '/' stays a stable, cacheable canonical URL (no per-user 302).
        const effectiveLanguage =
          url.pathname === '/' ? DEFAULT_LANGUAGE : languageContext.language;
        const effectiveSource = url.pathname === '/' ? 'default' : languageContext.source;

        const targetPath = getPortfolioTargetPath(url.pathname, effectiveLanguage);
        const targetUrl = new URL(request.url);
        targetUrl.pathname = targetPath;

        const localizedRequest = new Request(targetUrl.toString(), request);
        localizedRequest.headers.set('X-Detected-Language', effectiveLanguage);
        localizedRequest.headers.set('X-Language-Source', effectiveSource);

        let portfolioResponse = await portfolioWorker.fetch(localizedRequest, env, ctx);
        if (isHtmlResponse(portfolioResponse)) {
          portfolioResponse = await localizeHtmlResponse(
            portfolioResponse,
            effectiveLanguage,
            url.pathname
          );
        }

        // HTML pages must never 304 on the coarse day-granular Last-Modified /
        // deploy-day ETag: content can change within a single build day (e.g. a
        // same-day brand rollback) while those validators stay constant, and
        // Cloudflare strips the weak HTML ETag so no content-accurate validator
        // round-trips. Always serve a fresh 200 so redeploys are visible.
        response = applyResponseHeaders(portfolioResponse, url.pathname, {
          acceptEncoding: request.headers.get('Accept-Encoding'),
          language: effectiveLanguage,
          source: effectiveSource,
          varyAcceptLanguage: false,
        });
      } else {
        const portfolioResponse = await portfolioWorker.fetch(request, env, ctx);
        const pageLanguage = portfolioResponse.headers.get('Content-Language');
        response = applyResponseHeaders(portfolioResponse, url.pathname, {
          acceptEncoding: request.headers.get('Accept-Encoding'),
          language: pageLanguage || languageContext.language || DEFAULT_LANGUAGE,
          source: pageLanguage ? 'path' : languageContext.source,
        });
      }
    } catch (error) {
      console.error('[entry] Unhandled error:', /** @type {ErrLike} */ (error)?.message || error);
      response = new Response(JSON.stringify({ error: 'Internal server error' }), {
        status: 500,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    return response;
  },

  // Queue handler — delegate to job worker (it handles crawl-tasks + notifications queues).
  /**
   * @param {Parameters<typeof jobWorker.queue>[0]} batch
   * @param {Parameters<typeof jobWorker.queue>[1]} env
   * @param {Parameters<typeof jobWorker.queue>[2]} ctx
   */
  async queue(batch, env, ctx) {
    return jobWorker.queue(batch, env, ctx);
  },

  /**
   * @param {Parameters<typeof jobWorker.scheduled>[0]} controller
   * @param {Parameters<typeof jobWorker.scheduled>[1]} env
   * @param {Parameters<typeof jobWorker.scheduled>[2]} ctx
   */
  async scheduled(controller, env, ctx) {
    return jobWorker.scheduled(controller, env, ctx);
  },

  // Email Routing delivers jobkorea-2fa@jclee.me here; the job worker stores JobKorea 2FA codes.
  /**
   * @param {Parameters<typeof jobWorker.email>[0]} message
   * @param {Parameters<typeof jobWorker.email>[1]} env
   */
  async email(message, env) {
    return jobWorker.email(message, env);
  },
};
