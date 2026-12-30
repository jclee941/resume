/**
 * Failure-open dispatch and policy loader for T3 Code defect webhooks.
 * Reads runtime policy from D1 `config` (`t3_defect_webhook_v1`), reads destination URL & HMAC
 * secret from Worker env secrets, enforces KV per-defect cooldown, and records compact audit rows.
 */

import { postT3DefectWebhook } from './client.js';
import {
  ALLOWED_DEFECT_SCOPES,
  ALLOWED_DEFECT_SEVERITIES,
  DEFAULT_T3_DEFECT_POLICY,
  T3_DEFECT_WEBHOOK_CONFIG_KEY,
  buildT3DefectPayload,
  parseT3DefectWebhookPolicy,
  sanitizeDefectText,
  severityMeetsThreshold,
} from './contract.js';
import { validateT3DefectWebhookUrl } from './url.js';

const COOLDOWN_KV_PREFIX = 't3_defect_cd:';
const MIN_KV_TTL_SECONDS = 60;

/**
 * @typedef {{
 *   prepare(query: string): {
 *     bind(...values: unknown[]): {
 *       first?(): Promise<{ value?: unknown } | null>;
 *       run?(): Promise<unknown>;
 *     };
 *     first?(): Promise<{ value?: unknown } | null>;
 *   };
 * }} DefectWebhookDb
 *
 * @typedef {{
 *   get?(key: string): Promise<string | null>;
 *   put?(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
 * }} DefectWebhookKv
 *
 * @typedef {{
 *   JOB_DB?: DefectWebhookDb;
 *   RATE_LIMIT_KV?: DefectWebhookKv;
 *   T3_DEFECT_WEBHOOK_URL?: string;
 *   T3_DEFECT_WEBHOOK_SECRET?: string;
 *   [key: string]: unknown;
 * }} T3DefectWebhookEnv
 *
 * @typedef {{
 *   isActive: boolean;
 *   configured: boolean;
 *   policy: import('./contract.js').T3DefectWebhookPolicy;
 *   webhookUrl: string;
 *   hmacSecret: string;
 *   reason: string | null;
 * }} LoadedT3DefectWebhookConfig
 *
 * @typedef {{
 *   ok: boolean;
 *   skipped?: boolean;
 *   eventId?: string;
 *   defectKey?: string;
 *   statusCode?: number | null;
 *   error?: string | null;
 *   reason?: string | null;
 * }} DefectDispatchResult
 */

/**
 * @param {string} value
 * @returns {Promise<string>}
 */
async function shortSha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest).slice(0, 8), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
}

/**
 * @param {DefectWebhookDb | undefined} db
 * @returns {Promise<string | null>}
 */
async function readPolicyRow(db) {
  if (!db || typeof db.prepare !== 'function') return null;
  const stmt = db.prepare('SELECT value FROM config WHERE key = ?');
  if (!stmt || typeof stmt.bind !== 'function') return null;
  const bound = stmt.bind(T3_DEFECT_WEBHOOK_CONFIG_KEY);
  if (!bound || typeof bound.first !== 'function') return null;
  const row = await bound.first();
  if (!row || row.value === null || row.value === undefined) return null;
  return String(row.value);
}

/**
 * Load and validate T3 defect webhook policy + secrets. Fails closed whenever disabled or invalid.
 * @param {T3DefectWebhookEnv | null | undefined} env
 * @returns {Promise<LoadedT3DefectWebhookConfig>}
 */
export async function loadT3DefectWebhookConfig(env) {
  const fallbackPolicy = {
    ...DEFAULT_T3_DEFECT_POLICY,
    allowedScopes: [...DEFAULT_T3_DEFECT_POLICY.allowedScopes],
  };

  /** @type {string | null} */
  let rawPolicy;
  try {
    rawPolicy = await readPolicyRow(env?.JOB_DB);
  } catch {
    return {
      isActive: false,
      configured: false,
      policy: fallbackPolicy,
      webhookUrl: '',
      hmacSecret: '',
      reason: 'config_read_failed',
    };
  }

  /** @type {import('./contract.js').T3DefectWebhookPolicy} */
  let policy = fallbackPolicy;
  if (rawPolicy !== null && rawPolicy.trim() !== '') {
    try {
      policy = parseT3DefectWebhookPolicy(rawPolicy);
    } catch {
      return {
        isActive: false,
        configured: false,
        policy: fallbackPolicy,
        webhookUrl: '',
        hmacSecret: '',
        reason: 'invalid_policy',
      };
    }
  }

  let validatedUrl = '';
  let urlIssue = false;
  if (typeof env?.T3_DEFECT_WEBHOOK_URL === 'string' && env.T3_DEFECT_WEBHOOK_URL.trim()) {
    try {
      validatedUrl = validateT3DefectWebhookUrl(env.T3_DEFECT_WEBHOOK_URL);
    } catch {
      urlIssue = true;
    }
  }
  const cleanSecret =
    typeof env?.T3_DEFECT_WEBHOOK_SECRET === 'string' ? env.T3_DEFECT_WEBHOOK_SECRET.trim() : '';
  const configured = Boolean(validatedUrl && cleanSecret);

  if (!policy.enabled) {
    return {
      isActive: false,
      configured,
      policy,
      webhookUrl: '',
      hmacSecret: '',
      reason: 'disabled',
    };
  }
  if (urlIssue || !validatedUrl) {
    return {
      isActive: false,
      configured: false,
      policy,
      webhookUrl: '',
      hmacSecret: '',
      reason: urlIssue ? 'invalid_webhook_url' : 'missing_webhook_url',
    };
  }
  if (!cleanSecret) {
    return {
      isActive: false,
      configured: false,
      policy,
      webhookUrl: '',
      hmacSecret: '',
      reason: 'missing_hmac_secret',
    };
  }

  return {
    isActive: true,
    configured: true,
    policy,
    webhookUrl: validatedUrl,
    hmacSecret: cleanSecret,
    reason: null,
  };
}

/**
 * Safe read-only diagnostic summary (never exposes URL or secret).
 * @param {T3DefectWebhookEnv | null | undefined} env
 * @returns {Promise<{
 *   configured: boolean;
 *   enabled: boolean;
 *   ready: boolean;
 *   reason: string | null;
 *   policy: {
 *     allowedScopes: string[];
 *     minSeverity: string;
 *     cooldownSeconds: number;
 *     timeoutMs: number;
 *     maxFindings: number;
 *   };
 * }>}
 */
export async function getT3DefectWebhookStatus(env) {
  const cfg = await loadT3DefectWebhookConfig(env);
  return {
    configured: cfg.configured,
    enabled: cfg.policy.enabled,
    ready: cfg.isActive,
    reason: cfg.reason,
    policy: {
      allowedScopes: [...cfg.policy.allowedScopes],
      minSeverity: cfg.policy.minSeverity,
      cooldownSeconds: cfg.policy.cooldownSeconds,
      timeoutMs: cfg.policy.timeoutMs,
      maxFindings: cfg.policy.maxFindings,
    },
  };
}

/**
 * Best-effort audit record in D1 `notification_history` (never stores URL or secret).
 * @param {DefectWebhookDb | undefined} db
 * @param {import('./contract.js').T3DefectWebhookPayload} payload
 * @param {import('./client.js').WebhookDeliveryResult} delivery
 * @returns {Promise<void>}
 */
async function recordDeliveryAudit(db, payload, delivery) {
  if (!db || typeof db.prepare !== 'function') return;
  try {
    const stmt = db.prepare(
      `INSERT OR REPLACE INTO notification_history (
        id, event_type, data, channels, timestamp, status, results
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    if (!stmt || typeof stmt.bind !== 'function') return;
    const bound = stmt.bind(
      `t3-defect:${payload.event_id}`,
      't3_defect_webhook',
      JSON.stringify({
        eventId: payload.event_id,
        source: payload.source,
        defectKey: payload.defect_key,
        severity: payload.severity,
        platform: payload.platform,
        workflowId: payload.workflow_id,
        summary: payload.summary,
      }),
      JSON.stringify(['t3_defect_webhook']),
      payload.emitted_at,
      delivery.ok ? 'success' : 'failed',
      JSON.stringify({
        t3_defect_webhook: {
          sent: delivery.ok,
          statusCode: delivery.statusCode ?? null,
          error: delivery.error ?? null,
        },
      })
    );
    if (bound && typeof bound.run === 'function') {
      await bound.run();
    }
  } catch {
    // Audit persistence is strictly best-effort and must never affect callers.
  }
}

/**
 * Failure-open dispatch of a runtime or operator defect webhook to T3 Code.
 * @param {T3DefectWebhookEnv | null | undefined} env
 * @param {import('./contract.js').DefectPayloadInput} input
 * @param {{
 *   bypassCooldown?: boolean;
 *   bypassScopeFilter?: boolean;
 *   bypassSeverityFilter?: boolean;
 *   fetchImpl?: typeof fetch;
 * }} [options]
 * @returns {Promise<DefectDispatchResult>}
 */
export async function dispatchDefectWebhook(env, input, options = {}) {
  try {
    const cfg = await loadT3DefectWebhookConfig(env);
    if (!cfg.isActive) {
      return {
        ok: false,
        skipped: true,
        reason: cfg.reason || 'disabled_or_unconfigured',
        error: cfg.reason || 'disabled_or_unconfigured',
      };
    }

    const payload = buildT3DefectPayload(input, { maxFindings: cfg.policy.maxFindings });
    if (!options.bypassScopeFilter && !cfg.policy.allowedScopes.includes(payload.scope)) {
      return {
        ok: false,
        skipped: true,
        eventId: payload.event_id,
        defectKey: payload.defect_key,
        reason: 'scope_filtered',
      };
    }
    if (
      !options.bypassSeverityFilter &&
      !severityMeetsThreshold(payload.severity, cfg.policy.minSeverity)
    ) {
      return {
        ok: false,
        skipped: true,
        eventId: payload.event_id,
        defectKey: payload.defect_key,
        reason: 'severity_filtered',
      };
    }

    const kv = env?.RATE_LIMIT_KV;
    const useCooldown = !options.bypassCooldown && cfg.policy.cooldownSeconds > 0 && Boolean(kv);
    const cooldownKey = useCooldown
      ? `${COOLDOWN_KV_PREFIX}${await shortSha256Hex(payload.coalesce_key)}`
      : null;

    if (cooldownKey && kv && typeof kv.get === 'function') {
      try {
        const active = await kv.get(cooldownKey);
        if (active) {
          return {
            ok: false,
            skipped: true,
            eventId: payload.event_id,
            defectKey: payload.defect_key,
            reason: 'cooldown_active',
          };
        }
      } catch {
        // KV read error degrades open so a real defect is still delivered.
      }
    }

    const delivery = await postT3DefectWebhook({
      webhookUrl: cfg.webhookUrl,
      hmacSecret: cfg.hmacSecret,
      payload,
      timeoutMs: cfg.policy.timeoutMs,
      fetchImpl: options.fetchImpl,
    });

    if (delivery.ok && cooldownKey && kv && typeof kv.put === 'function') {
      try {
        await kv.put(cooldownKey, payload.event_id, {
          expirationTtl: Math.max(MIN_KV_TTL_SECONDS, cfg.policy.cooldownSeconds),
        });
      } catch {
        // Cooldown write is best-effort.
      }
    }

    await recordDeliveryAudit(env?.JOB_DB, payload, delivery);

    return {
      ok: delivery.ok,
      skipped: false,
      eventId: payload.event_id,
      defectKey: payload.defect_key,
      statusCode: delivery.statusCode ?? null,
      error: delivery.error ?? null,
      reason: delivery.ok ? null : (delivery.error ?? 'delivery_failed'),
    };
  } catch (error) {
    return {
      ok: false,
      skipped: false,
      error: error instanceof Error ? error.name : 'dispatch_error',
      reason: 'dispatch_error',
    };
  }
}

/**
 * Emit an immediate signed operator-submitted defect report, bypassing cooldown and filters.
 * Mirrors youtube's `dispatch_operator_defect_report`.
 * @param {T3DefectWebhookEnv | null | undefined} env
 * @param {{
 *   scope?: string;
 *   stage?: string;
 *   errorType?: string;
 *   severity?: string;
 *   platform?: string;
 *   workflowId?: string;
 *   summary?: string;
 *   observed?: string;
 *   reporter?: string;
 *   idempotencyKey?: string;
 *   evidence?: Record<string, unknown>;
 * }} report
 * @param {{ fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<{
 *   status: number;
 *   payload: {
 *     ok: boolean;
 *     accepted: boolean;
 *     eventId?: string;
 *     defectKey?: string;
 *     statusCode?: number | null;
 *     error?: string;
 *     code?: string;
 *   };
 * }>}
 */
export async function dispatchOperatorDefectReport(env, report, options = {}) {
  const observed = sanitizeDefectText(report?.observed, 1_200);
  if (!observed) {
    return {
      status: 400,
      payload: {
        ok: false,
        accepted: false,
        code: 'BLANK_OBSERVED',
        error: 'observed defect description is required',
      },
    };
  }

  let validatedScope = 'operator-report';
  if (report?.scope !== undefined && report.scope !== '') {
    const candidateScope = String(report.scope).trim().toLowerCase();
    if (
      !ALLOWED_DEFECT_SCOPES.includes(
        /** @type {import('./contract.js').DefectScope} */ (candidateScope)
      )
    ) {
      return {
        status: 400,
        payload: {
          ok: false,
          accepted: false,
          code: 'INVALID_SCOPE',
          error: `Unsupported defect scope: ${candidateScope}. Allowed: ${ALLOWED_DEFECT_SCOPES.join(', ')}`,
        },
      };
    }
    validatedScope = candidateScope;
  }

  let validatedSeverity = 'P1';
  if (report?.severity !== undefined && report.severity !== '') {
    const candidateSeverity = String(report.severity).trim().toUpperCase();
    if (
      !ALLOWED_DEFECT_SEVERITIES.includes(
        /** @type {import('./contract.js').DefectSeverity} */ (candidateSeverity)
      )
    ) {
      return {
        status: 400,
        payload: {
          ok: false,
          accepted: false,
          code: 'INVALID_SEVERITY',
          error: `Unsupported defect severity: ${candidateSeverity}. Allowed: ${ALLOWED_DEFECT_SEVERITIES.join(', ')}`,
        },
      };
    }
    validatedSeverity = candidateSeverity;
  }

  const cleanIdem = typeof report?.idempotencyKey === 'string' ? report.idempotencyKey.trim() : '';
  const eventId = cleanIdem
    ? `op-${await shortSha256Hex(cleanIdem)}`
    : `op-${crypto.randomUUID().slice(0, 12)}`;

  const result = await dispatchDefectWebhook(
    env,
    {
      source: 'operator_report',
      eventId,
      scope: validatedScope,
      stage: report?.stage || 'manual',
      errorType: report?.errorType || 'operator-reported',
      severity: validatedSeverity,
      platform: report?.platform || null,
      workflowId: report?.workflowId || null,
      summary: report?.summary || observed.slice(0, 240),
      observed,
      reporter: report?.reporter || 'admin-api',
      evidence: report?.evidence,
    },
    {
      bypassCooldown: true,
      bypassScopeFilter: true,
      bypassSeverityFilter: true,
      fetchImpl: options.fetchImpl,
    }
  );

  if (result.skipped) {
    return {
      status: 503,
      payload: {
        ok: false,
        accepted: false,
        eventId,
        code: 'DEFECT_WEBHOOK_UNAVAILABLE',
        error: `T3 defect webhook is not active (${result.reason || 'disabled'})`,
      },
    };
  }

  if (!result.ok) {
    return {
      status: 502,
      payload: {
        ok: false,
        accepted: false,
        eventId: result.eventId || eventId,
        defectKey: result.defectKey,
        statusCode: result.statusCode ?? null,
        code: 'DEFECT_WEBHOOK_DELIVERY_FAILED',
        error: `T3 defect webhook delivery failed (${result.error || 'unknown'})`,
      },
    };
  }

  return {
    status: 200,
    payload: {
      ok: true,
      accepted: true,
      eventId: result.eventId || eventId,
      defectKey: result.defectKey,
      statusCode: result.statusCode ?? 200,
    },
  };
}

/**
 * Convenience fail-open helper for workflow, cron, health-check, and DLQ failure paths.
 * @param {T3DefectWebhookEnv | null | undefined} env
 * @param {import('./contract.js').DefectPayloadInput} input
 * @returns {Promise<DefectDispatchResult>}
 */
export async function notifyDefectBestEffort(env, input) {
  try {
    return await dispatchDefectWebhook(env, input);
  } catch {
    return { ok: false, skipped: false, error: 'unexpected_error', reason: 'unexpected_error' };
  }
}
