import { CONTENT_LASTMOD, SITEMAP_XML } from '../../worker.js';

// Stamped into worker.js by the build from the last commit touching rendered content.
const BUILD_LASTMOD = CONTENT_LASTMOD;

// Derive HTTP-format Last-Modified and ETag from BUILD_LASTMOD so they cannot drift.
const BUILD_LASTMOD_HTTP = (() => {
  const d = new Date(`${BUILD_LASTMOD}T00:00:00Z`);
  return d.toUTCString();
})();

const BUILD_ETAG_VERSION = BUILD_LASTMOD.replace(/-/g, '');
const LAST_MODIFIED = BUILD_LASTMOD_HTTP;
const SITEMAP_ETAG = `W/"resume-sitemap-${BUILD_ETAG_VERSION}"`;
const DEFAULT_LANGUAGE = 'ko';
const SUPPORTED_LANGUAGES = ['ko', 'en', 'ja'];
const SINGLE_WORKER_PROFILE_SYNC_PATH = '/api/automation/resume-update';
const SINGLE_WORKER_PROFILE_SYNC_STATUS_PATTERN = /^\/api\/automation\/resume-update\/([^/]+)$/;
const JOB_ROUTE_PREFIX = '/job';
const LOCALE_ROUTES = new Set(['/', '/ko', '/ko/', '/en', '/en/', '/ja', '/ja/']); // /ko, /ko/, /en, /ja redirect to canonical URLs
const HREFLANG_LINKS = [
  '<link rel="alternate" hreflang="ko-KR" href="https://resume.jclee.me/" />',
  '<link rel="alternate" hreflang="en-US" href="https://resume.jclee.me/en/" />',
  '<link rel="alternate" hreflang="ja-JP" href="https://resume.jclee.me/ja/" />',
  '<link rel="alternate" hreflang="x-default" href="https://resume.jclee.me/" />',
].join('\n    ');

export {
  BUILD_ETAG_VERSION,
  DEFAULT_LANGUAGE,
  HREFLANG_LINKS,
  JOB_ROUTE_PREFIX,
  LAST_MODIFIED,
  LOCALE_ROUTES,
  SINGLE_WORKER_PROFILE_SYNC_PATH,
  SINGLE_WORKER_PROFILE_SYNC_STATUS_PATTERN,
  SITEMAP_ETAG,
  SITEMAP_XML,
  SUPPORTED_LANGUAGES,
};
