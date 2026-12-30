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
  const affectedUrls = healthEvaluation.services
    .filter(isServiceAffected)
    .map((service) => `${service.url} (${service.status_label})`);
  const bindingErrors = formatBindingStatus(healthEvaluation);
  await notifyDefectBestEffort(workflow.env, {
    scope: 'health-check',
    stage: 'probe',
    errorType: healthEvaluation.hasBindingFailure ? 'binding-down' : healthEvaluation.overallHealth,
    severity: escalationLevel === 'emergency' || escalationLevel === 'critical' ? 'P0' : 'P1',
    summary: `HealthCheck ${healthEvaluation.overallHealth} [${escalationLevel}] (consecutive=${consecutiveFailures})`,
    observed: [...affectedUrls, ...bindingErrors].join('; ') || healthEvaluation.overallHealth,
    evidence: {
      overallHealth: healthEvaluation.overallHealth,
      escalationLevel,
      consecutiveFailures,
      hasBindingFailure: healthEvaluation.hasBindingFailure,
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
