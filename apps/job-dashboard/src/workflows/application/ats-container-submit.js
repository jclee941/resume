import { planAtsFormFill } from '../../services/llm/form-filler.js';
import {
  extractCandidateContact,
  loadMasterResumeData,
  loadResumePdfAttachment,
} from '../../services/llm/resume-context.js';
import { EXTERNAL_ATS_PLATFORMS } from './platforms.js';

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
 *     LITELLM_API_KEY?: string;
 *     LITELLM_BASE_URL?: string;
 *     LITELLM_PRO_MODEL?: string;
 *     LITELLM_FALLBACK_MODELS?: string;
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
const CONTAINER_CALL_TIMEOUT_MS = 150_000;
const CONTAINER_HEALTH_TIMEOUT_MS = 25_000;

/** @type {Record<string, string[]>} */
const PLATFORM_ALLOWED_HOSTS = {
  greenhouse: ['greenhouse.io', 'coupang.jobs'],
  lever: ['lever.co'],
  ashby: ['ashbyhq.com'],
  greeting: ['greetinghr.com'],
};

class ContainerHttpError extends Error {
  /**
   * @param {number} status
   * @param {string} message
   */
  constructor(status, message) {
    super(message);
    this.name = 'ContainerHttpError';
    this.status = status;
  }
}

/**
 * Safely parses a JSON response body into a plain object, falling back to `{}` on `null`,
 * arrays, primitives, or invalid JSON.
 * @param {Response} response
 * @returns {Promise<Record<string, unknown>>}
 */
async function parseJsonObject(response) {
  const raw = await response.json().catch(() => null);
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? /** @type {Record<string, unknown>} */ (raw)
    : {};
}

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
    ...(typeof AbortSignal?.timeout === 'function'
      ? { signal: AbortSignal.timeout(CONTAINER_CALL_TIMEOUT_MS) }
      : {}),
  });
  const data = await parseJsonObject(response);
  if (!response.ok) {
    const err = typeof data.error === 'string' ? data.error : `HTTP ${response.status}`;
    throw new ContainerHttpError(response.status, `ATS container ${pathname} failed: ${err}`);
  }
  return data;
}

/**
 * Orchestrates inspect -> LiteLLM form plan -> safety gates -> submit inside AtsRunnerContainer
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
  const hasRequiredFileUpload =
    Array.isArray(formSchema.fields) &&
    formSchema.fields.some((field) => field.type === 'file' && field.required === true);
  if (hasRequiredFileUpload && !resumeFile) {
    return {
      success: false,
      platform,
      requiresBrowserAutomation: true,
      networkWrite: false,
      targetUrl,
      finalUrl: String(formSchema.finalUrl || targetUrl),
      coverLetter: fillPlan.coverLetter || coverLetter,
      draftAnswers: fillPlan.answers,
      error: 'Manual review required: master resume PDF attachment is unavailable in content_files',
    };
  }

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

/**
 * Checks whether the warm AtsRunnerContainer responds on `/healthz` and reports IPRoyal config status.
 * @param {AtsContainerContext['env']} env
 * @returns {Promise<{
 *   ok: boolean;
 *   status: 'healthy' | 'degraded' | 'error' | 'unreachable' | 'unbound';
 *   containerBound: boolean;
 *   tokenConfigured: boolean;
 *   proxyConfigured: boolean;
 *   latencyMs: number;
 *   warning?: string;
 *   error?: string;
 * }>}
 */
export async function checkAtsContainerHealth(env) {
  const safeEnv = env || {};
  const containerBound = Boolean(safeEnv.ATS_RUNNER);
  const tokenConfigured =
    typeof safeEnv.ATS_RUNNER_TOKEN === 'string' && Boolean(safeEnv.ATS_RUNNER_TOKEN.trim());
  if (!containerBound) {
    return {
      ok: false,
      status: 'unbound',
      containerBound: false,
      tokenConfigured,
      proxyConfigured: false,
      latencyMs: 0,
      error: 'ATS_RUNNER binding is not configured',
    };
  }

  const startedAt = Date.now();
  try {
    const runner = /** @type {AtsRunnerNamespace} */ (safeEnv.ATS_RUNNER);
    const stub = runner.get(runner.idFromName('ats-runner-0'));
    const response = await stub.fetch('http://container/healthz', {
      method: 'GET',
      ...(typeof AbortSignal?.timeout === 'function'
        ? { signal: AbortSignal.timeout(CONTAINER_HEALTH_TIMEOUT_MS) }
        : {}),
    });
    const latencyMs = Date.now() - startedAt;
    const data = await parseJsonObject(response);
    const proxyConfigured = data.proxyConfigured === true;
    const ok = response.ok && data.ok === true;
    return {
      ok,
      status: !response.ok ? 'error' : ok ? 'healthy' : 'degraded',
      containerBound: true,
      tokenConfigured,
      proxyConfigured,
      latencyMs,
      ...(!tokenConfigured ? { warning: 'ATS_RUNNER_TOKEN secret is not configured' } : {}),
      ...(!response.ok
        ? {
            error:
              typeof data.error === 'string'
                ? data.error
                : `Container healthz returned HTTP ${response.status}`,
          }
        : {}),
    };
  } catch (error) {
    return {
      ok: false,
      status: 'unreachable',
      containerBound: true,
      tokenConfigured,
      proxyConfigured: false,
      latencyMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * @param {string} value
 * @returns {string}
 */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * @param {string} value
 * @returns {Promise<string>}
 */
async function hashSessionSuffix(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .slice(0, 8)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Redacts candidate contact strings (including 2-3 char names, case-insensitive emails/URLs,
 * normalized/+82 phone variants), generic email/KR-phone patterns, and quoted option values.
 * @param {string} text
 * @param {Record<string, string>} contact
 * @returns {string}
 */
function redactContactValues(text, contact) {
  let result = text;
  /** @type {Set<string>} */
  const tokens = new Set();
  for (const [key, raw] of Object.entries(contact || {})) {
    const value = typeof raw === 'string' ? raw.trim() : '';
    const minLen = key === 'name' ? 2 : 4;
    if (value.length >= minLen) {
      tokens.add(value);
    }
    const digits = value.replace(/\D/g, '');
    if (digits.length >= 8) {
      tokens.add(digits);
      if (digits.startsWith('0')) {
        const local = digits.slice(1);
        tokens.add(local);
        tokens.add(`+82${local}`);
        tokens.add(`82${local}`);
      } else if (digits.startsWith('82') && digits.length >= 10) {
        const local = digits.slice(2);
        tokens.add(local);
        tokens.add(`0${local}`);
      }
    }
  }

  const orderedTokens = Array.from(tokens).sort((a, b) => b.length - a.length);
  for (const token of orderedTokens) {
    result = result.replace(new RegExp(escapeRegExp(token), 'gi'), '[redacted]');
  }
  result = result.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted]');
  result = result.replace(/(?:\+82[\s.-]?)?0?1[016789][-. ]?\d{3,4}[-. ]?\d{4}/g, '[redacted]');
  result = result.replace(/Value\s+"[^"]*"/g, 'Value "[redacted]"');
  return result;
}

/**
 * Sanitizes fill-plan error messages so JSON snippets and contact values never leak.
 * @param {unknown} error
 * @param {Record<string, string>} contact
 * @returns {string}
 */
function sanitizeFillPlanError(error, contact) {
  const raw = error instanceof Error ? error.message : String(error);
  const redacted = redactContactValues(raw, contact).replace(/["'][^"']{16,}["']/g, '"[redacted]"');
  return redacted.slice(0, 200);
}

/**
 * @param {string} rawHostname
 * @returns {boolean}
 */
function isBlockedHost(rawHostname) {
  const hostname = rawHostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (!hostname) return true;
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    return true;
  }
  const ipv4 = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (hostname.includes(':')) {
    if (hostname === '::1' || hostname === '::') return true;
    if (/^(?:fc|fd|fe[89ab]|::ffff:)/i.test(hostname)) {
      return true;
    }
  }
  return false;
}

/**
 * Validates that a diagnostic target URL uses HTTPS without embedded credentials or custom ports
 * and belongs to the target platform's public host allowlist.
 * @param {string} platform
 * @param {unknown} rawUrl
 * @returns {string | null}
 */
function parseHttpsInspectUrl(platform, rawUrl) {
  const allowedDomains = PLATFORM_ALLOWED_HOSTS[platform];
  if (!allowedDomains) return null;
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.port && parsed.port !== '443') return null;
  const host = parsed.hostname.trim().toLowerCase();
  if (isBlockedHost(host)) return null;
  if (!allowedDomains.some((domain) => host === domain || host.endsWith(`.${domain}`))) {
    return null;
  }
  return parsed.toString();
}

/**
 * Runs a strictly read-only `/ats/inspect-form` check on AtsRunnerContainer and optionally attaches
 * a PII-redacted LiteLLM fill-plan summary. Never submits applications.
 * @param {AtsContainerContext['env']} env
 * @param {Record<string, unknown>} params
 * @returns {Promise<{ status: number; payload: Record<string, unknown> }>}
 */
export async function inspectAtsFormViaContainer(env, params) {
  const safeEnv = env || {};
  const platform = String(params?.platform || '')
    .trim()
    .toLowerCase();
  if (!EXTERNAL_ATS_PLATFORMS.includes(platform)) {
    return {
      status: 400,
      payload: {
        ok: false,
        error: `Unsupported platform: ${platform || '(missing)'}. Allowed: ${EXTERNAL_ATS_PLATFORMS.join(', ')}`,
      },
    };
  }

  const targetUrl = parseHttpsInspectUrl(platform, params?.url);
  if (!targetUrl) {
    return {
      status: 400,
      payload: {
        ok: false,
        error: `A valid allowlisted https:// application URL is required for ${platform}`,
      },
    };
  }

  if (!safeEnv.ATS_RUNNER) {
    return {
      status: 503,
      payload: { ok: false, error: 'ATS_RUNNER container binding is not available' },
    };
  }
  const token = typeof safeEnv.ATS_RUNNER_TOKEN === 'string' ? safeEnv.ATS_RUNNER_TOKEN.trim() : '';
  if (!token) {
    return {
      status: 503,
      payload: { ok: false, error: 'ATS_RUNNER_TOKEN secret is not configured' },
    };
  }

  const sessionKey = `inspect-${platform}-${await hashSessionSuffix(targetUrl)}`;
  const poolKey = pickContainerPoolId(sessionKey);

  let inspect;
  try {
    inspect = await callContainer(safeEnv, poolKey, '/ats/inspect-form', {
      platform,
      url: targetUrl,
      sessionId: sessionKey,
    });
  } catch (error) {
    const status =
      error instanceof ContainerHttpError && (error.status === 400 || error.status === 422)
        ? error.status
        : 502;
    return {
      status,
      payload: {
        ok: false,
        readOnly: true,
        networkWrite: false,
        platform,
        targetUrl,
        error: error instanceof Error ? error.message : String(error),
      },
    };
  }

  const formSchema =
    inspect.formSchema && typeof inspect.formSchema === 'object'
      ? /** @type {import('../../services/llm/form-filler.js').AtsFormSchema & { submitSelector?: string }} */ (
          inspect.formSchema
        )
      : { fields: [] };
  const fields = Array.isArray(formSchema.fields) ? formSchema.fields : [];
  const fieldById = new Map(fields.map((f) => [f.fieldId, f]));

  /** @type {Record<string, unknown>} */
  const payload = {
    ok: true,
    readOnly: true,
    networkWrite: false,
    platform,
    targetUrl,
    finalUrl: String(inspect.finalUrl || formSchema.finalUrl || targetUrl),
    proxyUsed: inspect.proxyUsed === true,
    redirectedOffAllowlist: inspect.redirectedOffAllowlist === true,
    alreadyApplied: inspect.alreadyApplied === true,
    closed: inspect.closed === true,
    captchaDetected: inspect.captchaDetected === true,
    captchaType: typeof inspect.captchaType === 'string' ? inspect.captchaType : null,
    loginRequired: inspect.loginRequired === true,
    pageTitle: typeof formSchema.pageTitle === 'string' ? formSchema.pageTitle : null,
    hasResumeUpload: formSchema.hasResumeUpload === true,
    submitButtonFound: Boolean(formSchema.submitSelector),
    submitButtonText:
      typeof formSchema.submitButtonText === 'string' ? formSchema.submitButtonText : null,
    fieldCount: fields.length,
    requiredFieldCount: fields.filter((f) => f.required === true).length,
    fields: fields.slice(0, 60).map((f) => ({
      fieldId: f.fieldId,
      name: f.name || '',
      label: f.label || '',
      type: f.type || 'text',
      required: f.required === true,
      optionCount: Array.isArray(f.options) ? f.options.length : 0,
    })),
    ...(typeof inspect.error === 'string' ? { error: inspect.error } : {}),
  };

  const canPlanFill =
    params?.planFill === true &&
    !payload.redirectedOffAllowlist &&
    !payload.captchaDetected &&
    !payload.loginRequired &&
    !payload.alreadyApplied &&
    !payload.closed &&
    fields.length > 0;

  if (canPlanFill) {
    /** @type {Record<string, string>} */
    let candidateContact = {};
    try {
      const resumeData = await loadMasterResumeData(safeEnv);
      candidateContact = extractCandidateContact(resumeData);
      const job =
        params?.job && typeof params.job === 'object' && !Array.isArray(params.job)
          ? /** @type {Record<string, unknown>} */ (params.job)
          : {
              company:
                typeof params?.company === 'string' ? params.company : 'Diagnostic Inspection',
              position:
                typeof params?.position === 'string'
                  ? params.position
                  : formSchema.pageTitle || 'Security Engineer',
              source: platform,
              sourceUrl: targetUrl,
            };
      const fillPlan = await planAtsFormFill(safeEnv, {
        job,
        formSchema,
        resumeData,
        candidateContact,
      });
      payload.fillPlanSummary = {
        canSubmitSafely: fillPlan.canSubmitSafely,
        model: fillPlan.model || null,
        metricsFlagged: fillPlan.metricsFlagged === true,
        plannedAnswerCount: fillPlan.answers.length,
        plannedFields: fillPlan.answers.map((answer) => ({
          fieldId: answer.fieldId,
          label: redactContactValues(
            answer.label || answer.name || answer.fieldId,
            candidateContact
          ),
          type: answer.type || 'text',
          confidence: answer.confidence,
          hasValue:
            typeof answer.value === 'boolean'
              ? answer.value
              : String(answer.value || '').trim().length > 0,
        })),
        unresolvedRequiredCount: fillPlan.unresolvedRequiredFields.length,
        unresolvedRequiredFields: fillPlan.unresolvedRequiredFields.map((item) => {
          const matchedField = fieldById.get(item.fieldId);
          return {
            fieldId: matchedField ? item.fieldId : 'unknown',
            label: redactContactValues(
              matchedField ? matchedField.label || matchedField.name || item.fieldId : item.label,
              candidateContact
            ),
            reason: redactContactValues(item.reason, candidateContact),
          };
        }),
        coverLetterChars: fillPlan.coverLetter.length,
      };
    } catch (error) {
      payload.fillPlanError = sanitizeFillPlanError(error, candidateContact);
    }
  }

  return { status: 200, payload };
}
