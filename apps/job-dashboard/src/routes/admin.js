import { jsonResponse } from '../middleware/cors.js';
import { getConfig, saveConfig } from '../services/config.js';
import { runBrowserSmoke, smokeCookiesFor } from '../handlers/browser/smoke.js';
import { handleApplicationHistorySync } from '../handlers/applications/history-sync-operation.js';
import { handlePublicJobsCollect } from '../handlers/public-jobs/collect-operation.js';
import {
  handleListDiscoveredJobs,
  handleUpdateDiscoveredJobStatus,
} from '../handlers/public-jobs/list-operation.js';
import { refreshWantedSession } from '../handlers/wanted/mint-session.js';
import { refreshJobKoreaSession } from '../handlers/jobkorea/mint-session.js';
import { refreshRememberSession } from '../services/remember/remember-session.js';
import { completeRememberMfa } from '../services/remember/remember-mfa.js';
import { enqueueTask } from '../queues/queue-enqueuer.js';
import { getQueueCapability, parseQueueRequest, QUEUE_NAME } from '../queues/queue-request.js';
import {
  checkAtsContainerHealth,
  inspectAtsFormViaContainer,
} from '../workflows/application/ats-container-submit.js';
import {
  dispatchOperatorDefectReport,
  getT3DefectWebhookStatus,
} from '../services/t3-defect-webhook/index.js';

/**
 * @typedef {import('../router.js').RouteHandler} RouteHandler
 *
 * @typedef {Parameters<typeof runBrowserSmoke>[0]
 *   & Parameters<typeof smokeCookiesFor>[0]
 *   & Parameters<typeof refreshWantedSession>[0]
 *   & Parameters<typeof refreshJobKoreaSession>[0]
 *   & Parameters<typeof refreshRememberSession>[0]
 *   & Parameters<typeof handleApplicationHistorySync>[0]
 *   & Parameters<typeof handlePublicJobsCollect>[0]
 *   & Parameters<typeof handleListDiscoveredJobs>[0]
 *   & Parameters<typeof enqueueTask>[0]
 *   & Parameters<typeof checkAtsContainerHealth>[0]
 *   & Parameters<typeof inspectAtsFormViaContainer>[0]
 *   & import('../services/t3-defect-webhook/dispatch.js').T3DefectWebhookEnv
 *   & NonNullable<Parameters<typeof getQueueCapability>[0]>
 *   & {
 *       JOB_DB: Parameters<typeof getConfig>[0];
 *       RESUME_SYNC_WORKFLOW?: { create(options?: { params?: unknown }): Promise<{ id: string }> };
 *     }} AdminEnv
 *
 * @typedef {{
 *   get(path: string, handler: RouteHandler): void;
 *   post(path: string, handler: RouteHandler): void;
 *   put(path: string, handler: RouteHandler): void;
 * }} AdminRouter
 *
 * @typedef {{
 *   env: AdminEnv;
 *   diagnostics: { checkBindings(req: Request): Promise<Response> | Response };
 *   log: { error(message: string, error: unknown): unknown };
 * }} AdminContext
 */

/**
 * @param {AdminRouter} router
 * @param {AdminContext} ctx
 */
export function registerAdminRoutes(router, ctx) {
  const { env, diagnostics, log } = ctx;

  router.get('/api/diagnostics/bindings', (req) => diagnostics.checkBindings(req));

  router.get('/api/ats/health', async () => {
    const result = await checkAtsContainerHealth(env);
    return jsonResponse(result, result.ok ? 200 : result.containerBound ? 502 : 503);
  });

  router.get('/api/ops/defect-webhook/status', async () => {
    const status = await getT3DefectWebhookStatus(env);
    return jsonResponse(status, 200);
  });

  router.post('/api/ops/defect-reports', async (req) => {
    /** @type {Record<string, unknown> | null} */
    let body;
    try {
      body = /** @type {Record<string, unknown> | null} */ (await req.json());
    } catch {
      return jsonResponse(
        {
          ok: false,
          accepted: false,
          code: 'INVALID_JSON',
          error: 'Request body must be valid JSON',
        },
        400
      );
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonResponse(
        {
          ok: false,
          accepted: false,
          code: 'INVALID_JSON',
          error: 'Request body must be a JSON object',
        },
        400
      );
    }
    const result = await dispatchOperatorDefectReport(env, {
      scope: typeof body.scope === 'string' ? body.scope : undefined,
      stage: typeof body.stage === 'string' ? body.stage : undefined,
      errorType: typeof body.errorType === 'string' ? body.errorType : undefined,
      severity: typeof body.severity === 'string' ? body.severity : undefined,
      platform: typeof body.platform === 'string' ? body.platform : undefined,
      workflowId: typeof body.workflowId === 'string' ? body.workflowId : undefined,
      summary: typeof body.summary === 'string' ? body.summary : undefined,
      observed: typeof body.observed === 'string' ? body.observed : undefined,
      reporter: typeof body.reporter === 'string' ? body.reporter : undefined,
      idempotencyKey: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : undefined,
      evidence:
        body.evidence && typeof body.evidence === 'object' && !Array.isArray(body.evidence)
          ? /** @type {Record<string, unknown>} */ (body.evidence)
          : undefined,
    });
    return jsonResponse(result.payload, result.status);
  });

  router.post('/api/ats/inspect', async (req) => {
    /** @type {Record<string, unknown> | null} */
    let body;
    try {
      body = /** @type {Record<string, unknown> | null} */ (await req.json());
    } catch {
      return jsonResponse(
        { ok: false, code: 'INVALID_JSON', error: 'Request body must be valid JSON' },
        400
      );
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonResponse(
        { ok: false, code: 'INVALID_JSON', error: 'Request body must be a JSON object' },
        400
      );
    }
    if (body.planFill !== undefined && typeof body.planFill !== 'boolean') {
      return jsonResponse(
        { ok: false, code: 'INVALID_PLAN_FILL', error: 'planFill must be a boolean' },
        400
      );
    }
    const result = await inspectAtsFormViaContainer(env, body);
    return jsonResponse(result.payload, result.status);
  });

  // CF-native: live validation harness for the Wave 2 Browser Rendering broker.
  // Optional ?url= lets an admin probe a real target (e.g. JobKorea/Wanted) to
  // observe live page state (content / login / captcha / blocked) before Wave 3.
  // ?session=jobkorea replays the stored KV session, only on that platform's host.
  // ?html=1 adds the rendered page HTML (reading a platform page's markup).
  router.get('/api/browser/smoke', async (req) => {
    const params = new URL(req.url).searchParams;
    const target = params.get('url');
    const session = params.get('session');
    /** @type {NonNullable<Parameters<typeof runBrowserSmoke>[1]>} */
    const opts = target ? { url: target } : {};
    if (params.get('screenshot') === '1') opts.screenshot = true;
    if (params.get('html') === '1') opts.html = true;
    if (session) {
      const replay = await smokeCookiesFor(env, session, target || '');
      if (!replay.ok) return jsonResponse({ ok: false, error: replay.error }, replay.status);
      opts.cookies = replay.cookies;
    }
    const result = await runBrowserSmoke(env, opts);
    return jsonResponse(result, result.ok ? 200 : 502);
  });

  router.post('/api/applications/sync', (req) => handleApplicationHistorySync(env, req));
  router.get('/api/public-jobs', (req) => handleListDiscoveredJobs(env, req));
  router.post('/api/public-jobs/collect', (req) => handlePublicJobsCollect(env, req));
  router.put('/api/public-jobs/:id/status', (req) =>
    handleUpdateDiscoveredJobStatus(env, req, req.params.id)
  );

  router.get('/api/config', () => getConfig(env.JOB_DB));
  router.put('/api/config', (req) => saveConfig(req, env.JOB_DB));

  router.post('/api/queue/enqueue', async (req) => {
    const parsed = await parseQueueRequest(req);
    if (!parsed.ok) {
      return jsonResponse({ error: parsed.error }, 400);
    }

    const capability = getQueueCapability(env);
    if (!capability.available) {
      return jsonResponse(
        { error: 'Queue unavailable', status: 'disabled', available: false, queue: QUEUE_NAME },
        503
      );
    }

    try {
      const { type, payload, priority, delaySeconds } = parsed.value;
      await enqueueTask(env, { type, payload, priority }, { delaySeconds });

      return jsonResponse(
        {
          success: true,
          status: 'accepted',
          queue: QUEUE_NAME,
          type,
          priority,
          delaySeconds,
        },
        202
      );
    } catch (err) {
      log.error('Queue enqueue failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return jsonResponse({ error: 'Failed to enqueue task' }, 500);
    }
  });

  router.get('/api/queue/status', async () => {
    const capability = getQueueCapability(env);
    return jsonResponse(capability, capability.available ? 200 : 503);
  });

  // Mint a fresh Wanted OneID session cookie and store it in KV as
  // `auth:wanted` (Wave 1 root-unblocker for the Wanted sync/crawl paths).
  router.post('/api/wanted/refresh-session', async () => {
    const r = await refreshWantedSession(env);
    return jsonResponse(r, r.ok ? 200 : 502);
  });

  // Mint a fresh JobKorea session cookie (email/password login through Browser
  // Rendering) and store it in KV as `auth:jobkorea`; a CAPTCHA
  // challenge fails the mint.
  router.post('/api/jobkorea/refresh-session', async () => {
    const r = await refreshJobKoreaSession(env);
    return jsonResponse(r, r.ok ? 200 : 502);
  });

  // Mint a fresh Remember session token and store it in KV as `auth:remember`.
  // When Remember requires SMS MFA, starts an encrypted challenge in KV, sends
  // one SMS OTP, notifies Slack, and returns 202 so the caller can complete it.
  router.post('/api/remember/refresh-session', async () => {
    const r = await refreshRememberSession(env);
    return jsonResponse(r, rememberRefreshStatus(r));
  });

  router.post('/api/remember/mfa/verify', async (req) => {
    /** @type {{ code?: unknown; triggerSync?: unknown } | null} */
    let body;
    try {
      body = /** @type {{ code?: unknown; triggerSync?: unknown } | null} */ (await req.json());
    } catch {
      return jsonResponse(
        { ok: false, code: 'INVALID_JSON', error: 'Request body must be valid JSON' },
        400
      );
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonResponse(
        { ok: false, code: 'INVALID_JSON', error: 'Request body must be a JSON object' },
        400
      );
    }
    if (body.triggerSync !== undefined && typeof body.triggerSync !== 'boolean') {
      return jsonResponse(
        { ok: false, code: 'INVALID_TRIGGER_SYNC', error: 'triggerSync must be a boolean' },
        400
      );
    }
    const code = typeof body.code === 'string' ? body.code : '';
    const triggerSync = body.triggerSync !== false;
    const result = await completeRememberMfa(env, code);
    if (!result.ok) {
      return jsonResponse(result, rememberMfaErrorStatus(result));
    }
    if (!triggerSync || !env.RESUME_SYNC_WORKFLOW) {
      return jsonResponse(result, 200);
    }
    try {
      const instance = await env.RESUME_SYNC_WORKFLOW.create({
        params: { platforms: ['remember'], dryRun: false, source: 'remember-mfa' },
      });
      return jsonResponse({ ...result, syncInstanceId: instance.id }, 200);
    } catch (error) {
      const syncError = error instanceof Error ? error.message : String(error);
      log.error('Remember resume sync trigger after MFA failed', { error: syncError });
      return jsonResponse({ ...result, syncError }, 200);
    }
  });
}

/**
 * @param {{ ok: boolean; mfaInitiated?: boolean; limitReached?: boolean; code?: string }} result
 * @returns {number}
 */
function rememberRefreshStatus(result) {
  if (result.ok) return 200;
  if (result.mfaInitiated) return 202;
  if (
    result.limitReached ||
    result.code === 'REMEMBER_MFA_SEND_LIMIT' ||
    result.code === 'REMEMBER_MFA_MAX_ATTEMPTS'
  ) {
    return 429;
  }
  if (result.code === 'REMEMBER_MFA_NOT_CONFIGURED') return 503;
  return 502;
}

/**
 * @param {{ code: string; upstreamStatus?: number; rejected?: boolean; challengeCleared?: boolean }} result
 * @returns {number}
 */
function rememberMfaErrorStatus({ code, upstreamStatus, rejected, challengeCleared }) {
  if (code === 'REMEMBER_MFA_INVALID_CODE') return 400;
  if (code === 'REMEMBER_MFA_MAX_ATTEMPTS') return 429;
  if (code === 'REMEMBER_MFA_NO_CHALLENGE' || code === 'REMEMBER_MFA_EXPIRED' || challengeCleared) {
    return 409;
  }
  if (code === 'REMEMBER_MFA_NOT_CONFIGURED') return 503;
  if (
    rejected ||
    (typeof upstreamStatus === 'number' && upstreamStatus >= 400 && upstreamStatus < 500)
  ) {
    return 422;
  }
  return 502;
}
