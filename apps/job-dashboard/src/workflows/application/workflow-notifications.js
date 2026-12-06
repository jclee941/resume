import { JOBKOREA_2FA_REQUIRED } from '../../handlers/jobkorea/mint-session.js';
import { NotificationService, escapeSlackMrkdwn } from '../../services/notifications.js';

/**
 * @typedef {import('./application-submission-gates.js').GateJob & {
 *   matchScore?: number | string;
 * }} ApprovedJob
 *
 * @typedef {{
 *   notified: boolean;
 *   reason?: string;
 *   waitTime?: number;
 * }} WorkflowNotificationOutcome
 */

const MAX_RATE_LIMIT_DEFERRALS = 3;

/**
 * @param {{ env: import('../../services/notifications.js').NotificationEnv }} ctx
 * @returns {NotificationService}
 */
export function createNotificationService(ctx) {
  return new NotificationService(ctx.env);
}

/**
 * @param {NotificationService} notificationService
 * @param {string} text
 * @returns {Promise<WorkflowNotificationOutcome>}
 */
async function deliverWorkflowNotification(notificationService, text) {
  const result = await notificationService.sendSlackNotification({ text });
  if (!result || result.sent) {
    return { notified: true };
  }
  if (result.reason === 'not_configured' || result.reason === 'disabled') {
    return { notified: false, reason: result.reason };
  }
  if (
    result.reason === 'rate_limited' &&
    typeof result.waitTime === 'number' &&
    result.waitTime > 0
  ) {
    return { notified: false, reason: 'rate_limited', waitTime: result.waitTime };
  }
  throw new Error(
    `Slack notification delivery failed (${result.reason || 'unknown'}): ${result.error || 'unknown error'}`
  );
}

/**
 * @param {import('cloudflare:workers').WorkflowStep} step
 * @param {string} stepName
 * @param {import('cloudflare:workers').WorkflowStepConfig} stepConfig
 * @param {() => Promise<WorkflowNotificationOutcome>} deliverFn
 * @returns {Promise<WorkflowNotificationOutcome>}
 */
export async function runRateLimitedNotificationStep(step, stepName, stepConfig, deliverFn) {
  let outcome = await step.do(stepName, stepConfig, deliverFn);
  for (let deferral = 1; deferral <= MAX_RATE_LIMIT_DEFERRALS; deferral++) {
    if (
      outcome?.notified !== false ||
      outcome.reason !== 'rate_limited' ||
      typeof outcome.waitTime !== 'number' ||
      outcome.waitTime <= 0
    ) {
      break;
    }
    const delaySeconds = Math.max(1, Math.ceil(outcome.waitTime / 1000));
    const waitStep = deferral === 1 ? `${stepName}-wait` : `${stepName}-wait-${deferral}`;
    const retryStep = deferral === 1 ? `${stepName}-retry` : `${stepName}-retry-${deferral}`;
    await step.sleep(waitStep, `${delaySeconds} seconds`);
    outcome = await step.do(retryStep, stepConfig, deliverFn);
  }
  if (outcome?.notified === false && outcome.reason === 'rate_limited') {
    throw new Error('Slack notification delivery failed (rate_limited): exhausted deferrals');
  }
  return outcome;
}

/**
 * @param {NotificationService} notificationService
 * @param {string} triggerType
 * @param {string[]} platforms
 * @returns {Promise<WorkflowNotificationOutcome>}
 */
export async function notifyNoJobs(notificationService, triggerType, platforms) {
  return deliverWorkflowNotification(
    notificationService,
    '🔍 *Application Workflow Complete*\n\n' +
      `*Trigger*: ${escapeSlackMrkdwn(triggerType)}\n` +
      `*Platforms*: ${escapeSlackMrkdwn(platforms.join(', '))}\n` +
      '*Result*: No jobs found matching criteria'
  );
}

/**
 * @param {NotificationService} notificationService
 * @param {string} triggerType
 * @param {string[]} platforms
 * @param {string} reason
 * @returns {Promise<WorkflowNotificationOutcome>}
 */
export async function notifyFailure(notificationService, triggerType, platforms, reason) {
  return deliverWorkflowNotification(
    notificationService,
    '*Application Workflow Failed*\n\n' +
      `*Trigger*: ${escapeSlackMrkdwn(triggerType)}\n` +
      `*Platforms*: ${escapeSlackMrkdwn(platforms.join(', '))}\n` +
      `*Result*: ${escapeSlackMrkdwn(reason)}`
  );
}

/**
 * @param {NotificationService} notificationService
 * @param {{ stats: { jobsFound: number; jobsApproved: number; jobsApplied: number; jobsFailed: number }; errors?: unknown[] }} workflow
 * @param {string} triggerType
 * @param {boolean} dryRun
 * @param {ApprovedJob[]} approvedJobs
 * @returns {Promise<WorkflowNotificationOutcome>}
 */
export async function notifyCompletion(
  notificationService,
  workflow,
  triggerType,
  dryRun,
  approvedJobs
) {
  const { jobsApplied, jobsFailed } = workflow.stats;
  const { icon, status } = completionOutcome(jobsApplied, jobsFailed);
  const errorLines = formatWorkflowErrors(workflow.errors);
  const twoFactorNote = workflow.errors?.some(
    (error) => /** @type {{ code?: unknown } | null} */ (error)?.code === JOBKOREA_2FA_REQUIRED
  )
    ? '\n\n⚠️ JobKorea login needs two-factor authentication cleared; remaining JobKorea jobs were skipped.'
    : '';

  return deliverWorkflowNotification(
    notificationService,
    `${icon} *Application Workflow Complete*\n\n` +
      `*Status*: ${status}\n` +
      `*Trigger*: ${escapeSlackMrkdwn(triggerType)}\n` +
      `*Mode*: ${dryRun ? 'Dry Run' : 'Live'}\n\n` +
      '*Stats*:\n' +
      `  Found: ${workflow.stats.jobsFound}\n` +
      `  Approved: ${workflow.stats.jobsApproved}\n` +
      `  Applied: ${jobsApplied}\n` +
      `  Failed: ${jobsFailed}\n\n` +
      `*Top Jobs*:\n${topApprovedJobs(approvedJobs)}${errorLines}${twoFactorNote}`
  );
}

/**
 * @param {number} jobsApplied
 * @param {number} jobsFailed
 * @returns {{ icon: string; status: string }}
 */
function completionOutcome(jobsApplied, jobsFailed) {
  if (jobsApplied > 0 && jobsFailed === 0) return { icon: '✅', status: 'Success' };
  if (jobsApplied > 0 && jobsFailed > 0) return { icon: '⚠️', status: 'Partial' };
  if (jobsFailed > 0) return { icon: '❌', status: 'Failed' };
  return { icon: 'ℹ️', status: 'No Action' };
}

/**
 * @param {unknown[] | undefined} errors
 * @returns {string}
 */
function formatWorkflowErrors(errors) {
  if (!Array.isArray(errors) || errors.length === 0) return '';
  const lines = errors
    .flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return [];
      const record =
        /** @type {{ jobId?: unknown; platform?: unknown; step?: unknown; error?: unknown }} */ (
          entry
        );
      const message = typeof record.error === 'string' ? record.error.trim() : '';
      if (!message) return [];
      const label = [record.jobId, record.platform, record.step].find(
        (value) => typeof value === 'string' && value.trim() !== ''
      );
      const text = escapeSlackMrkdwn(message.slice(0, 120));
      return [label ? `  • ${escapeSlackMrkdwn(String(label))}: ${text}` : `  • ${text}`];
    })
    .slice(0, 3);
  return lines.length > 0 ? `\n\n*Errors*:\n${lines.join('\n')}` : '';
}

/**
 * @param {ApprovedJob[]} approvedJobs
 * @returns {string}
 */
function topApprovedJobs(approvedJobs) {
  return (
    approvedJobs
      .slice(0, 5)
      .map(
        (job) =>
          `  • ${escapeSlackMrkdwn(job.company)} - ${escapeSlackMrkdwn(job.position)} (${job.matchScore}%)`
      )
      .join('\n') || 'None'
  );
}
