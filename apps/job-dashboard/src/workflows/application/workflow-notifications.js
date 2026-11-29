import { JOBKOREA_2FA_REQUIRED } from '../../handlers/jobkorea/mint-session.js';
import { NotificationService, escapeHtml } from '../../services/notifications.js';

/**
 * @typedef {import('./application-submission-gates.js').GateJob & {
 *   matchScore?: number | string;
 * }} ApprovedJob
 */

/**
 * @param {{ env: import('../../services/notifications.js').NotificationEnv }} ctx
 * @returns {NotificationService}
 */
export function createNotificationService(ctx) {
  return new NotificationService(ctx.env);
}

/**
 * @param {NotificationService} notificationService
 * @param {string} triggerType
 * @param {string[]} platforms
 * @returns {Promise<void>}
 */
export async function notifyNoJobs(notificationService, triggerType, platforms) {
  await notificationService.sendTelegramNotification({
    text:
      '🔍 <b>Application Workflow Complete</b>\n\n' +
      `<b>Trigger</b>: ${triggerType}\n` +
      `<b>Platforms</b>: ${platforms.join(', ')}\n` +
      '<b>Result</b>: No jobs found matching criteria',
  });
}

/**
 * @param {NotificationService} notificationService
 * @param {string} triggerType
 * @param {string[]} platforms
 * @param {string} reason
 * @returns {Promise<void>}
 */
export async function notifyFailure(notificationService, triggerType, platforms, reason) {
  await notificationService.sendTelegramNotification({
    text:
      '<b>Application Workflow Failed</b>\n\n' +
      `<b>Trigger</b>: ${escapeHtml(triggerType)}\n` +
      `<b>Platforms</b>: ${escapeHtml(platforms.join(', '))}\n` +
      `<b>Result</b>: ${escapeHtml(reason)}`,
  });
}

/**
 * @param {NotificationService} notificationService
 * @param {{ stats: { jobsFound: number; jobsApproved: number; jobsApplied: number; jobsFailed: number }; errors?: unknown[] }} workflow
 * @param {string} triggerType
 * @param {boolean} dryRun
 * @param {ApprovedJob[]} approvedJobs
 * @returns {Promise<void>}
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

  await notificationService.sendTelegramNotification({
    text:
      `${icon} <b>Application Workflow Complete</b>\n\n` +
      `<b>Status</b>: ${status}\n` +
      `<b>Trigger</b>: ${triggerType}\n` +
      `<b>Mode</b>: ${dryRun ? 'Dry Run' : 'Live'}\n\n` +
      '<b>Stats</b>:\n' +
      `  Found: ${workflow.stats.jobsFound}\n` +
      `  Approved: ${workflow.stats.jobsApproved}\n` +
      `  Applied: ${jobsApplied}\n` +
      `  Failed: ${jobsFailed}\n\n` +
      `<b>Top Jobs</b>:\n${topApprovedJobs(approvedJobs)}${errorLines}${twoFactorNote}`,
  });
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
      const text = escapeHtml(message.slice(0, 120));
      return [label ? `  • ${escapeHtml(String(label))}: ${text}` : `  • ${text}`];
    })
    .slice(0, 3);
  return lines.length > 0 ? `\n\n<b>Errors</b>:\n${lines.join('\n')}` : '';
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
        (job) => `  • ${escapeHtml(job.company)} - ${escapeHtml(job.position)} (${job.matchScore}%)`
      )
      .join('\n') || 'None'
  );
}
