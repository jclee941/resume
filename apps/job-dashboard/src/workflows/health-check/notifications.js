import { sendSlackNotification, escapeSlackMrkdwn } from '../../services/notifications.js';
import { notifyDefectBestEffort } from '../../services/t3-defect-webhook/index.js';
import { getEscalationLevel, isServiceAffected } from './evaluation.js';

/**
 * @typedef {{
 *   url: string;
 *   status_label: string;
 *   latencyMs: number;
 *   healthy: boolean;
 *   [key: string]: unknown;
 * }} EvaluatedService
 *
 * @typedef {{
 *   healthy: boolean;
 *   error?: string;
 * }} EvaluatedBinding
 *
 * @typedef {{
 *   services: EvaluatedService[];
 *   bindings: { d1: EvaluatedBinding; kv: EvaluatedBinding };
 *   overallHealth: string;
 *   hasBindingFailure: boolean;
 *   hasDown: boolean;
 *   hasDegraded: boolean;
 * }} HealthEvaluation
 *
 * @typedef {'emergency' | 'critical' | 'warning' | 'none'} EscalationLevel
 *
 * @typedef {{
 *   env: import('../../services/notifications.js').NotificationEnv;
 *   getConsecutiveFailures(): Promise<number>;
 * }} HealthWorkflow
 */

/** @type {Record<string, string>} */
const ESCALATION_EMOJI = {
  warning: '🟡',
  critical: '🔴',
  emergency: '🚨',
};

/**
 * Map health evaluation and escalation streak to defect webhook severity.
 * Latency-only degradation (all endpoints HTTP 200 and bindings healthy) starts at P2
 * so transient single-run spikes do not trigger P1 incident automation until sustained.
 *
 * @param {HealthEvaluation} healthEvaluation
 * @param {EscalationLevel} escalationLevel
 * @returns {'P0' | 'P1' | 'P2'}
 */
export function resolveHealthDefectSeverity(healthEvaluation, escalationLevel) {
  const hasDown =
    typeof healthEvaluation.hasDown === 'boolean'
      ? healthEvaluation.hasDown
      : Array.isArray(healthEvaluation.services)
        ? healthEvaluation.services.some((service) => !service.healthy)
        : true;
  const hasBindingFailure =
    typeof healthEvaluation.hasBindingFailure === 'boolean'
      ? healthEvaluation.hasBindingFailure
      : healthEvaluation.bindings
        ? !healthEvaluation.bindings.d1?.healthy || !healthEvaluation.bindings.kv?.healthy
        : true;
  const isLatencyOnlyDegraded =
    healthEvaluation.overallHealth === 'degraded' && !hasDown && !hasBindingFailure;

  if (isLatencyOnlyDegraded) {
    if (escalationLevel === 'emergency') return 'P0';
    if (escalationLevel === 'critical') return 'P1';
    return 'P2';
  }

  return escalationLevel === 'emergency' || escalationLevel === 'critical' ? 'P0' : 'P1';
}

/**
 * @param {HealthWorkflow} workflow
 * @param {HealthEvaluation} healthEvaluation
 * @param {string} startedAt
 * @returns {Promise<{ notified: boolean; escalationLevel: EscalationLevel; consecutiveFailures: number }>}
 */
export async function notifyHealthFailure(workflow, healthEvaluation, startedAt) {
  const consecutiveFailures = (await workflow.getConsecutiveFailures()) + 1;
  const escalationLevel = getEscalationLevel(consecutiveFailures);
  const message = buildHealthFailureMessage({
    healthEvaluation,
    escalationLevel,
    consecutiveFailures,
    startedAt,
  });

  await sendSlackNotification(workflow.env, message);
  const affectedServices = healthEvaluation.services.filter(isServiceAffected);
  const affectedUrls = affectedServices.map(
    (service) => `${service.url} (${service.status_label}, ${service.latencyMs}ms)`
  );
  const maxLatencyMs = affectedServices.reduce((max, service) => {
    const latency = Number(service.latencyMs);
    return Number.isFinite(latency) && latency > max ? latency : max;
  }, 0);
  const bindingErrors = formatBindingStatus(healthEvaluation);
  await notifyDefectBestEffort(workflow.env, {
    scope: 'health-check',
    stage: 'probe',
    errorType: healthEvaluation.hasBindingFailure ? 'binding-down' : healthEvaluation.overallHealth,
    severity: resolveHealthDefectSeverity(healthEvaluation, escalationLevel),
    summary: `HealthCheck ${healthEvaluation.overallHealth} [${escalationLevel}] (consecutive=${consecutiveFailures})`,
    observed: [...affectedUrls, ...bindingErrors].join('; ') || healthEvaluation.overallHealth,
    evidence: {
      overallHealth: healthEvaluation.overallHealth,
      escalationLevel,
      consecutiveFailures,
      hasBindingFailure: healthEvaluation.hasBindingFailure,
      affected_count: affectedServices.length,
      max_latency_ms: maxLatencyMs,
    },
  });

  return { notified: true, escalationLevel, consecutiveFailures };
}

/**
 * @param {{
 *   healthEvaluation: HealthEvaluation;
 *   escalationLevel: EscalationLevel;
 *   consecutiveFailures: number;
 *   startedAt: string;
 * }} params
 * @returns {string}
 */
export function buildHealthFailureMessage({
  healthEvaluation,
  escalationLevel,
  consecutiveFailures,
  startedAt,
}) {
  const emoji = ESCALATION_EMOJI[escalationLevel] || '🟡';
  const affectedServices = formatAffectedServices(healthEvaluation.services);
  const bindingStatus = formatBindingStatus(healthEvaluation);

  let message =
    `${emoji} *Health Check: ${healthEvaluation.overallHealth.toUpperCase()} [${escalationLevel.toUpperCase()}]*\n\n` +
    `*Affected Services*:\n${affectedServices}`;

  if (bindingStatus.length) {
    message += `\n\n*Binding Issues*:\n${bindingStatus.join('\n')}`;
  }

  message +=
    `\n\n*Consecutive Failures*: ${consecutiveFailures}\n` +
    `*Escalation*: ${escalationLevel}\n` +
    `*Checked at*: ${startedAt}`;

  return message;
}

/**
 * @param {EvaluatedService[]} services
 * @returns {string}
 */
function formatAffectedServices(services) {
  return services
    .filter(isServiceAffected)
    .map(
      (service) =>
        `• ${escapeSlackMrkdwn(service.url)}: ${escapeSlackMrkdwn(service.status_label)} (${service.latencyMs}ms)`
    )
    .join('\n');
}

/**
 * @param {HealthEvaluation} healthEvaluation
 * @returns {string[]}
 */
function formatBindingStatus(healthEvaluation) {
  /** @type {string[]} */
  const bindingStatus = [];

  if (!healthEvaluation.hasBindingFailure) {
    return bindingStatus;
  }

  if (!healthEvaluation.bindings.d1.healthy) {
    bindingStatus.push(`• D1: DOWN (${escapeSlackMrkdwn(healthEvaluation.bindings.d1.error)})`);
  }

  if (!healthEvaluation.bindings.kv.healthy) {
    bindingStatus.push(`• KV: DOWN (${escapeSlackMrkdwn(healthEvaluation.bindings.kv.error)})`);
  }

  return bindingStatus;
}
