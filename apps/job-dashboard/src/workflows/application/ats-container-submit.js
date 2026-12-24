import { planAtsFormFill } from '../../services/llm/form-filler.js';
import {
  extractCandidateContact,
  loadMasterResumeData,
  loadResumePdfAttachment,
} from '../../services/llm/resume-context.js';

/**
 * @typedef {{
 *   idFromName(name: string): unknown;
 *   get(id: unknown): { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
 * }} AtsRunnerNamespace
 *
 * @typedef {{
 *   env: {
 *     ATS_RUNNER?: AtsRunnerNamespace;
 *     ATS_RUNNER_TOKEN?: string;
 *     CLIPROXY_API_KEY?: string;
 *     JOB_DB?: import('../../services/llm/resume-context.js').ResumeContextDb;
 *     [key: string]: unknown;
 *   };
 * }} AtsContainerContext
 *
 * @typedef {{
 *   platform: string;
 *   job?: Record<string, unknown>;
 *   resume?: unknown;
 *   coverLetter?: string;
 *   dryRun?: boolean;
 *   cookies?: unknown[];
 * }} AtsContainerSubmitParams
 */

const CONTAINER_POOL_SIZE = 2;

/**
 * Maps a per-job sticky session key deterministically onto a fixed warm container pool
 * so `max_instances: 2` is never exhausted while keeping per-job IPRoyal sticky sessions.
 * @param {string} sessionKey
 * @returns {string}
 */
function pickContainerPoolId(sessionKey) {
  let hash = 0;
  for (let i = 0; i < sessionKey.length; i += 1) {
    hash = (hash * 31 + sessionKey.charCodeAt(i)) >>> 0;
  }
  return `ats-runner-${hash % CONTAINER_POOL_SIZE}`;
}

/**
 * @param {AtsContainerContext['env']} env
 * @param {string} poolKey
 * @param {string} pathname
 * @param {Record<string, unknown>} payload
 * @returns {Promise<Record<string, unknown>>}
 */
async function callContainer(env, poolKey, pathname, payload) {
  const runner = env.ATS_RUNNER;
  if (!runner) {
    throw new Error('ATS_RUNNER binding is not configured');
  }
  const token = typeof env.ATS_RUNNER_TOKEN === 'string' ? env.ATS_RUNNER_TOKEN.trim() : '';
  if (!token) {
    throw new Error('ATS_RUNNER_TOKEN secret is not configured');
  }
  const stub = runner.get(runner.idFromName(poolKey));
  const response = await stub.fetch(`http://container${pathname}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = /** @type {Record<string, unknown>} */ (await response.json().catch(() => ({})));
  if (!response.ok) {
    const err = typeof data.error === 'string' ? data.error : `HTTP ${response.status}`;
    throw new Error(`ATS container ${pathname} failed: ${err}`);
  }
  return data;
}

/**
 * Orchestrates inspect -> Gemini Pro form plan -> safety gates -> submit inside AtsRunnerContainer
 * using one sticky IPRoyal residential session per job attempt.
 * @param {AtsContainerContext} ctx
 * @param {AtsContainerSubmitParams} params
 * @returns {Promise<import('./application-submitters.js').SubmitResult>}
 */
export async function submitViaAtsContainer(
  ctx,
  { platform, job = {}, coverLetter, dryRun = true, cookies }
) {
  const env = ctx.env || {};
  const targetUrl = String(job.applicationUrl || job.sourceUrl || job.url || '').trim();
  if (!env.ATS_RUNNER) {
    return {
      success: false,
      platform,
      requiresBrowserAutomation: true,
      networkWrite: false,
      targetUrl,
      error: 'ATS_RUNNER container binding is not available',
    };
  }
  if (typeof env.ATS_RUNNER_TOKEN !== 'string' || !env.ATS_RUNNER_TOKEN.trim()) {
    return {
      success: false,
      platform,
      requiresBrowserAutomation: true,
      networkWrite: false,
      targetUrl,
      coverLetter,
      error: 'ATS_RUNNER_TOKEN secret is not configured',
    };
  }
  if (!targetUrl) {
    return {
      success: false,
      platform,
      requiresBrowserAutomation: true,
      networkWrite: false,
      error: `Missing application URL for ${platform}`,
    };
  }

  const jobId = String(job.id || job.sourceId || targetUrl);
  const sessionKey =
    `${platform}-${jobId}`.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || 'ats-run';
  const poolKey = pickContainerPoolId(sessionKey);

  const inspect = await callContainer(env, poolKey, '/ats/inspect-form', {
    platform,
    url: targetUrl,
    sessionId: sessionKey,
    ...(Array.isArray(cookies) && cookies.length > 0 ? { cookies } : {}),
  });

  if (inspect.redirectedOffAllowlist) {
    return {
      success: false,
      platform,
      requiresBrowserAutomation: true,
      networkWrite: false,
      targetUrl,
      finalUrl: String(inspect.finalUrl || targetUrl),
      coverLetter,
      error: String(
        inspect.error || 'Redirected outside allowlisted ATS host — manual review required'
      ),
    };
  }
  if (inspect.alreadyApplied) {
    return {
      success: false,
      alreadyApplied: true,
      status: 'already_applied',
      platform,
      finalUrl: String(inspect.finalUrl || targetUrl),
      networkWrite: false,
    };
  }
  if (inspect.closed) {
    return {
      success: false,
      skipped: true,
      status: 'skipped',
      platform,
      finalUrl: String(inspect.finalUrl || targetUrl),
      networkWrite: false,
      error: 'Skipped: posting is closed',
    };
  }
  if (inspect.captchaDetected || inspect.loginRequired) {
    return {
      success: false,
      platform,
      requiresBrowserAutomation: true,
      networkWrite: false,
      targetUrl,
      finalUrl: String(inspect.finalUrl || targetUrl),
      coverLetter,
      error: inspect.captchaDetected
        ? `Anti-bot gate (${String(inspect.captchaType || 'captcha')}) requires manual completion`
        : 'Portal login required before submitting application',
    };
  }

  const formSchema = /** @type {import('../../services/llm/form-filler.js').AtsFormSchema} */ (
    inspect.formSchema || { fields: [] }
  );
  const resumeData = await loadMasterResumeData(env);
  const candidateContact = extractCandidateContact(resumeData);
  const fillPlan = await planAtsFormFill(env, {
    job,
    formSchema,
    resumeData,
    candidateContact,
  });

  if (!fillPlan.canSubmitSafely) {
    return {
      success: false,
      platform,
      requiresBrowserAutomation: true,
      networkWrite: false,
      targetUrl,
      finalUrl: String(formSchema.finalUrl || targetUrl),
      coverLetter: fillPlan.coverLetter || coverLetter,
      draftAnswers: fillPlan.answers,
      unresolvedRequiredFields: fillPlan.unresolvedRequiredFields,
      error: `Manual review required: ${fillPlan.unresolvedRequiredFields.map((f) => f.label).join(', ') || 'policy guard blocked auto-submit'}`,
    };
  }

  const isKorean =
    platform === 'greeting' ||
    platform === 'jobkorea' ||
    /[가-힣]/.test(String(job.position || job.description || ''));
  const resumeFile = formSchema.hasResumeUpload
    ? await loadResumePdfAttachment(
        env,
        typeof job.resumePdfPath === 'string' ? job.resumePdfPath : undefined,
        { language: isKorean ? 'ko' : 'en' }
      )
    : null;

  const submit = await callContainer(env, poolKey, '/ats/submit', {
    platform,
    url: targetUrl,
    sessionId: sessionKey,
    dryRun,
    fillPlan,
    ...(resumeFile ? { resumeFile } : {}),
    ...(Array.isArray(cookies) && cookies.length > 0 ? { cookies } : {}),
  });

  return {
    ...submit,
    platform,
    coverLetter: fillPlan.coverLetter || coverLetter,
    success: submit.success === true,
  };
}
