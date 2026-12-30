/**
 * Shared contracts and sanitization primitives for T3 Code defect webhook notifications.
 * Mirrors youtube/src/core/t3_defect_webhook.py for the Cloudflare Workers resume runtime.
 */

export const T3_DEFECT_WEBHOOK_CONFIG_KEY = 't3_defect_webhook_v1';
export const T3_DEFECT_WEBHOOK_EVENT = 'resume.defect';
export const T3_DEFECT_WEBHOOK_REPO = 'jclee941/resume';

/** @type {readonly ['P0', 'P1', 'P2']} */
export const ALLOWED_DEFECT_SEVERITIES = Object.freeze(['P0', 'P1', 'P2']);

/** @type {readonly ['auto-apply', 'workflow', 'cron', 'health-check', 'resume-sync', 'queue-dlq', 'ats-container', 'operator-report']} */
export const ALLOWED_DEFECT_SCOPES = Object.freeze([
  'auto-apply',
  'workflow',
  'cron',
  'health-check',
  'resume-sync',
  'queue-dlq',
  'ats-container',
  'operator-report',
]);

/** @type {Record<DefectSeverity, number>} */
const SEVERITY_RANK = { P0: 0, P1: 1, P2: 2 };

/**
 * @typedef {'P0' | 'P1' | 'P2'} DefectSeverity
 * @typedef {'auto-apply'
 *   | 'workflow'
 *   | 'cron'
 *   | 'health-check'
 *   | 'resume-sync'
 *   | 'queue-dlq'
 *   | 'ats-container'
 *   | 'operator-report'} DefectScope
 *
 * @typedef {{
 *   enabled: boolean;
 *   allowedScopes: DefectScope[];
 *   minSeverity: DefectSeverity;
 *   cooldownSeconds: number;
 *   timeoutMs: number;
 *   maxFindings: number;
 * }} T3DefectWebhookPolicy
 *
 * @typedef {{
 *   stage: string;
 *   category: string;
 *   observed: string;
 * }} ObservedDefectFinding
 *
 * @typedef {{
 *   schema_version: '1';
 *   source: 'runtime_defect' | 'operator_report';
 *   event_id: string;
 *   actionable: 'true' | 'false';
 *   repo: string;
 *   scope: DefectScope;
 *   stage: string;
 *   error_type: string;
 *   severity: DefectSeverity;
 *   defect_key: string;
 *   coalesce_key: string;
 *   platform: string | null;
 *   workflow_id: string | null;
 *   summary: string;
 *   findings: ObservedDefectFinding[];
 *   evidence: Record<string, string | number | boolean>;
 *   reporter: string | null;
 *   emitted_at: string;
 * }} T3DefectWebhookPayload
 *
 * @typedef {{
 *   source?: 'runtime_defect' | 'operator_report';
 *   eventId?: string;
 *   scope?: string;
 *   stage?: string;
 *   errorType?: string;
 *   severity?: string;
 *   platform?: string | null;
 *   workflowId?: string | null;
 *   summary?: string;
 *   observed?: string;
 *   findings?: Array<{ stage?: unknown; category?: unknown; observed?: unknown }>;
 *   evidence?: Record<string, unknown>;
 *   reporter?: string | null;
 *   emittedAt?: string;
 * }} DefectPayloadInput
 */

/** @type {Readonly<T3DefectWebhookPolicy>} */
export const DEFAULT_T3_DEFECT_POLICY = Object.freeze({
  enabled: false,
  allowedScopes: [...ALLOWED_DEFECT_SCOPES],
  minSeverity: 'P1',
  cooldownSeconds: 1_800,
  timeoutMs: 4_000,
  maxFindings: 6,
});

const ALLOWED_POLICY_KEYS = new Set([
  'enabled',
  'allowedScopes',
  'minSeverity',
  'cooldownSeconds',
  'timeoutMs',
  'maxFindings',
]);

/**
 * Strip control characters, collapse whitespace, and redact credential/PII tokens.
 * @param {unknown} value
 * @param {number} [maxLen]
 * @returns {string}
 */
export function sanitizeDefectText(value, maxLen = 320) {
  if (value === null || value === undefined) return '';
  let text = '';
  const raw = String(value);
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    text += code < 32 || code === 127 ? ' ' : raw[i];
  }
  text = text
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[redacted]@')
    .replace(/https:\/\/hooks\.slack\.com\/services\/[^\s]+/gi, '[redacted-slack-webhook]')
    .replace(
      /\bauthorization\s*[:=]\s*(?:(?:basic|bearer|token|digest)\s+)?[^\s,;]+/gi,
      '[redacted-header]'
    )
    .replace(
      /\b(?:set-)?cookie\s*[:=]\s*[^\s,;]+(?:;\s*[A-Za-z0-9_.-]+=[^\s,;]*)*(?:;\s*(?:path|domain|expires|max-age|samesite)=[^\s,;]*|;\s*(?:httponly|secure))*/gi,
      '[redacted-header]'
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]')
    .replace(/\b(?:gh[pous]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[redacted-token]')
    .replace(/\b(?:sk|xox[bpoas]|pat)-[A-Za-z0-9_-]{8,}/gi, '[redacted-token]')
    .replace(/\bop:\/\/[^\s]+/gi, '[redacted-op-ref]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted-email]')
    .replace(
      /(?<!\d)(?:\+82[\s.-]?0?1[016789]|01[016789])[-. ]?\d{3,4}[-. ]?\d{4}(?!\d)/g,
      '[redacted-phone]'
    )
    .replace(/\s{2,}/g, ' ')
    .trim();
  return text.slice(0, Math.max(0, maxLen));
}

/**
 * @param {unknown} value
 * @param {string} fallback
 * @param {number} [maxLen]
 * @returns {string}
 */
export function normalizeDefectSlug(value, fallback, maxLen = 48) {
  const cleaned = sanitizeDefectText(value, maxLen * 2)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen);
  return cleaned || fallback;
}

/**
 * @param {unknown} raw
 * @param {DefectSeverity} [fallback]
 * @returns {DefectSeverity}
 */
export function normalizeDefectSeverity(raw, fallback = 'P1') {
  const upper = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (upper === 'P0' || upper === 'P1' || upper === 'P2') {
    return upper;
  }
  return fallback;
}

/**
 * @param {unknown} raw
 * @param {DefectScope} [fallback]
 * @returns {DefectScope}
 */
export function normalizeDefectScope(raw, fallback = 'workflow') {
  const lower = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  for (const scope of ALLOWED_DEFECT_SCOPES) {
    if (scope === lower) return scope;
  }
  return fallback;
}

/**
 * @param {DefectSeverity} severity
 * @param {DefectSeverity} minSeverity
 * @returns {boolean}
 */
export function severityMeetsThreshold(severity, minSeverity) {
  return SEVERITY_RANK[severity] <= SEVERITY_RANK[minSeverity];
}

/**
 * Parse and validate the D1 `t3_defect_webhook_v1` runtime policy (extra keys rejected).
 * @param {unknown} raw
 * @returns {T3DefectWebhookPolicy}
 */
export function parseT3DefectWebhookPolicy(raw) {
  /** @type {unknown} */
  let parsed = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      return { ...DEFAULT_T3_DEFECT_POLICY, allowedScopes: [...ALLOWED_DEFECT_SCOPES] };
    }
    parsed = JSON.parse(trimmed);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('t3_defect_webhook_v1 policy must be a JSON object');
  }
  const record = /** @type {Record<string, unknown>} */ (parsed);
  for (const key of Object.keys(record)) {
    if (!ALLOWED_POLICY_KEYS.has(key)) {
      throw new Error(`Unsupported policy key: ${key}`);
    }
  }

  const enabled = record.enabled === undefined ? false : record.enabled;
  if (typeof enabled !== 'boolean') {
    throw new Error('policy.enabled must be a boolean');
  }

  /** @type {DefectScope[]} */
  let allowedScopes = [...ALLOWED_DEFECT_SCOPES];
  if (record.allowedScopes !== undefined) {
    if (!Array.isArray(record.allowedScopes)) {
      throw new Error('policy.allowedScopes must be an array');
    }
    /** @type {DefectScope[]} */
    const normalized = [];
    /** @type {Set<DefectScope>} */
    const seen = new Set();
    for (const item of record.allowedScopes) {
      if (typeof item !== 'string') {
        throw new Error('policy.allowedScopes entries must be strings');
      }
      const token = item.trim().toLowerCase();
      const matched = ALLOWED_DEFECT_SCOPES.find((scope) => scope === token);
      if (!matched) {
        throw new Error(`Unsupported defect scope: ${token || '(blank)'}`);
      }
      if (!seen.has(matched)) {
        seen.add(matched);
        normalized.push(matched);
      }
    }
    allowedScopes = normalized;
  }

  /** @type {DefectSeverity} */
  let minSeverity = DEFAULT_T3_DEFECT_POLICY.minSeverity;
  if (record.minSeverity !== undefined) {
    const upper =
      typeof record.minSeverity === 'string' ? record.minSeverity.trim().toUpperCase() : '';
    if (upper !== 'P0' && upper !== 'P1' && upper !== 'P2') {
      throw new Error(`Unsupported minSeverity: ${String(record.minSeverity)}`);
    }
    minSeverity = upper;
  }

  const cooldownSeconds =
    record.cooldownSeconds === undefined
      ? DEFAULT_T3_DEFECT_POLICY.cooldownSeconds
      : Number(record.cooldownSeconds);
  if (!Number.isInteger(cooldownSeconds) || cooldownSeconds < 0 || cooldownSeconds > 86_400) {
    throw new Error('policy.cooldownSeconds must be an integer between 0 and 86400');
  }

  const timeoutMs =
    record.timeoutMs === undefined ? DEFAULT_T3_DEFECT_POLICY.timeoutMs : Number(record.timeoutMs);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 500 || timeoutMs > 10_000) {
    throw new Error('policy.timeoutMs must be an integer between 500 and 10000');
  }

  const maxFindings =
    record.maxFindings === undefined
      ? DEFAULT_T3_DEFECT_POLICY.maxFindings
      : Number(record.maxFindings);
  if (!Number.isInteger(maxFindings) || maxFindings < 1 || maxFindings > 20) {
    throw new Error('policy.maxFindings must be an integer between 1 and 20');
  }

  return {
    enabled,
    allowedScopes,
    minSeverity,
    cooldownSeconds,
    timeoutMs,
    maxFindings,
  };
}

/**
 * @param {DefectPayloadInput['findings']} rawFindings
 * @param {string} fallbackStage
 * @param {string} fallbackCategory
 * @param {string} fallbackObserved
 * @param {number} maxFindings
 * @returns {ObservedDefectFinding[]}
 */
function normalizeFindings(
  rawFindings,
  fallbackStage,
  fallbackCategory,
  fallbackObserved,
  maxFindings
) {
  const limit = Math.max(1, Math.min(20, maxFindings));
  /** @type {ObservedDefectFinding[]} */
  const findings = [];
  /** @type {Set<string>} */
  const seen = new Set();

  if (Array.isArray(rawFindings)) {
    for (const item of rawFindings) {
      if (findings.length >= limit) break;
      if (!item || typeof item !== 'object') continue;
      const observed = sanitizeDefectText(item.observed, 400);
      if (!observed) continue;
      const stage = normalizeDefectSlug(item.stage, fallbackStage, 48);
      const category = normalizeDefectSlug(item.category, fallbackCategory, 48);
      const dedupeKey = `${stage}:${observed}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      findings.push({ stage, category, observed });
    }
  }

  if (findings.length === 0) {
    const observed = sanitizeDefectText(fallbackObserved, 600);
    if (observed) {
      findings.push({ stage: fallbackStage, category: fallbackCategory, observed });
    }
  }

  return findings;
}

/**
 * @param {Record<string, unknown> | undefined} rawEvidence
 * @returns {Record<string, string | number | boolean>}
 */
function sanitizeEvidence(rawEvidence) {
  /** @type {Record<string, string | number | boolean>} */
  const out = {};
  if (!rawEvidence || typeof rawEvidence !== 'object' || Array.isArray(rawEvidence)) {
    return out;
  }
  let count = 0;
  for (const [rawKey, rawValue] of Object.entries(rawEvidence)) {
    if (count >= 16) break;
    const key = normalizeDefectSlug(rawKey, '', 40);
    if (!key) continue;
    if (typeof rawValue === 'boolean') {
      out[key] = rawValue;
      count += 1;
    } else if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
      out[key] = rawValue;
      count += 1;
    } else if (typeof rawValue === 'string') {
      const cleaned = sanitizeDefectText(rawValue, 200);
      if (cleaned) {
        out[key] = cleaned;
        count += 1;
      }
    }
  }
  return out;
}

/**
 * Build a compact, sanitized, schema-bound T3 defect webhook payload.
 * @param {DefectPayloadInput} input
 * @param {{ maxFindings?: number }} [options]
 * @returns {T3DefectWebhookPayload}
 */
export function buildT3DefectPayload(input, options = {}) {
  const source = input.source === 'operator_report' ? 'operator_report' : 'runtime_defect';
  const scope = normalizeDefectScope(
    input.scope,
    source === 'operator_report' ? 'operator-report' : 'workflow'
  );
  const stage = normalizeDefectSlug(input.stage, 'runtime', 48);
  const errorType = normalizeDefectSlug(input.errorType, 'failure', 48);
  const severity = normalizeDefectSeverity(input.severity, 'P1');
  const platform = input.platform ? normalizeDefectSlug(input.platform, '', 32) || null : null;
  const workflowId = input.workflowId ? sanitizeDefectText(input.workflowId, 96) || null : null;
  const defectKey = `${scope}:${stage}:${errorType}`;
  const coalesceKey = platform
    ? `resume-defect:${defectKey}:${platform}`
    : `resume-defect:${defectKey}`;
  const maxFindings = options.maxFindings ?? DEFAULT_T3_DEFECT_POLICY.maxFindings;
  const summary = sanitizeDefectText(input.summary || input.observed || defectKey, 300);
  const findings = normalizeFindings(
    input.findings,
    stage,
    errorType,
    input.observed || summary || defectKey,
    maxFindings
  );
  const eventId =
    sanitizeDefectText(input.eventId, 96) ||
    `${source === 'operator_report' ? 'op' : 'def'}-${crypto.randomUUID().slice(0, 12)}`;
  const reporter = input.reporter ? sanitizeDefectText(input.reporter, 80) || null : null;
  const emittedAt =
    typeof input.emittedAt === 'string' && input.emittedAt.trim()
      ? input.emittedAt.trim()
      : new Date().toISOString();

  return {
    schema_version: '1',
    source,
    event_id: eventId,
    actionable: 'true',
    repo: T3_DEFECT_WEBHOOK_REPO,
    scope,
    stage,
    error_type: errorType,
    severity,
    defect_key: defectKey,
    coalesce_key: coalesceKey,
    platform,
    workflow_id: workflowId,
    summary,
    findings,
    evidence: sanitizeEvidence(input.evidence),
    reporter,
    emitted_at: emittedAt,
  };
}
