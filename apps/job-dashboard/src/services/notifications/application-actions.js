import { escapeSlackMrkdwn } from './formatters.js';
import { sendSlackNotification } from './delivery.js';

/**
 * @typedef {{
 *   id?: string;
 *   company?: string;
 *   position?: string;
 *   source?: string;
 *   status?: string;
 *   applied_at?: string;
 *   job_title?: string;
 *   platform?: string;
 *   match_score?: number | string;
 *   [key: string]: unknown;
 * }} ApplicationRow
 *
 * @typedef {{
 *   prepare(query: string): {
 *     bind(...values: unknown[]): {
 *       run(): Promise<{ meta?: { changes?: number } }>;
 *       first(): Promise<ApplicationRow | null>;
 *     };
 *   };
 * }} ActionDb
 *
 * @typedef {{
 *   env: { JOB_DB: ActionDb };
 *   slackWebhookUrl?: string;
 *   slackBotToken?: string;
 *   slackChannelId?: string;
 *   rateLimiter: import('./delivery.js').RateLimiterLike;
 * }} ActionService
 */

/**
 * @typedef {{ ok: true }
 *   | { ok: false; reason: 'already_decided'; currentStatus: string }
 *   | { ok: false; reason: 'not_found' }} DecisionOutcome
 */

// Approval buttons carry approval_requests ids (ApplicationWorkflow and the
// notification queue); older messages may still carry applications ids.
/**
 * @param {ActionService} service
 * @param {string} id
 * @param {string} decision
 * @returns {Promise<DecisionOutcome>}
 */
async function recordDecision(service, id, decision) {
  const db = service.env.JOB_DB;
  const approval = await db
    .prepare(
      `
        UPDATE approval_requests
        SET status = ?, reviewed_by = 'slack', reviewed_at = datetime('now'),
            updated_at = datetime('now')
        WHERE id = ? AND status = 'pending'
      `
    )
    .bind(decision, id)
    .run();
  if (approval.meta?.changes) return { ok: true };

  const existingApproval = await db
    .prepare('SELECT status FROM approval_requests WHERE id = ?')
    .bind(id)
    .first();
  if (existingApproval) {
    return {
      ok: false,
      reason: 'already_decided',
      currentStatus: String(existingApproval.status || 'unknown'),
    };
  }

  const decidedAtColumn = decision === 'approved' ? 'approved_at' : 'rejected_at';
  const application = await db
    .prepare(
      `UPDATE applications SET status = ?, ${decidedAtColumn} = datetime('now') WHERE id = ? AND status = 'pending'`
    )
    .bind(decision, id)
    .run();
  if (application.meta?.changes) return { ok: true };

  const existingApplication = await db
    .prepare('SELECT status FROM applications WHERE id = ?')
    .bind(id)
    .first();
  if (existingApplication) {
    return {
      ok: false,
      reason: 'already_decided',
      currentStatus: String(existingApplication.status || 'unknown'),
    };
  }

  return { ok: false, reason: 'not_found' };
}

/**
 * @param {ActionService} service
 * @param {string} applicationId
 * @returns {Promise<{ success: boolean; message: string }>}
 */
export async function approveApplication(service, applicationId) {
  try {
    const outcome = await recordDecision(service, applicationId, 'approved');
    if (!outcome.ok) {
      if (outcome.reason === 'already_decided') {
        return {
          success: false,
          message: `⚠️ Application ${applicationId} is already ${outcome.currentStatus} and cannot be changed.`,
        };
      }
      return { success: false, message: `❌ Application ${applicationId} not found.` };
    }
    return { success: true, message: `✅ Application ${applicationId} approved.` };
  } catch (error) {
    console.error('[NotificationService] Approve error:', error);
    return {
      success: false,
      message: `❌ Failed to approve: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * @param {ActionService} service
 * @param {string} applicationId
 * @returns {Promise<{ success: boolean; message: string }>}
 */
export async function rejectApplication(service, applicationId) {
  try {
    const outcome = await recordDecision(service, applicationId, 'rejected');
    if (!outcome.ok) {
      if (outcome.reason === 'already_decided') {
        return {
          success: false,
          message: `⚠️ Application ${applicationId} is already ${outcome.currentStatus} and cannot be changed.`,
        };
      }
      return { success: false, message: `❌ Application ${applicationId} not found.` };
    }
    return { success: true, message: `❌ Application ${applicationId} rejected.` };
  } catch (error) {
    console.error('[NotificationService] Reject error:', error);
    return {
      success: false,
      message: `❌ Failed to reject: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * @param {ActionService} service
 * @param {string} applicationId
 * @param {{ channel?: string }} [options]
 * @returns {Promise<{ success: boolean; message: string }>}
 */
export async function viewApplicationDetails(service, applicationId, options = {}) {
  try {
    const db = service.env.JOB_DB;
    const approval = await db
      .prepare(
        'SELECT id, job_title, company, platform, match_score, status FROM approval_requests WHERE id = ?'
      )
      .bind(applicationId)
      .first();
    if (approval) {
      await sendSlackNotification(
        service,
        { text: formatApprovalDetails(approval) },
        options.channel ? { channel: options.channel } : undefined
      );
      return { success: true, message: 'Details sent.' };
    }

    const application = await db
      .prepare('SELECT * FROM applications WHERE id = ?')
      .bind(applicationId)
      .first();

    if (!application) {
      return { success: false, message: `Application ${applicationId} not found.` };
    }

    const text =
      '📋 *Application Details*\n\n' +
      `*ID:* \`${escapeSlackMrkdwn(application.id)}\`\n` +
      `*Company:* ${escapeSlackMrkdwn(application.company)}\n` +
      `*Position:* ${escapeSlackMrkdwn(application.position)}\n` +
      `*Platform:* ${escapeSlackMrkdwn(application.source)}\n` +
      `*Status:* ${escapeSlackMrkdwn(application.status)}\n` +
      `*Applied:* ${escapeSlackMrkdwn(application.applied_at || 'N/A')}`;

    await sendSlackNotification(
      service,
      { text },
      options.channel ? { channel: options.channel } : undefined
    );
    return { success: true, message: 'Details sent.' };
  } catch (error) {
    console.error('[NotificationService] View error:', error);
    return {
      success: false,
      message: `Failed to fetch details: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * @param {ApplicationRow} approval
 * @returns {string}
 */
function formatApprovalDetails(approval) {
  return (
    '📋 *Approval Request*\n\n' +
    `*ID:* \`${escapeSlackMrkdwn(approval.id)}\`\n` +
    `*Company:* ${escapeSlackMrkdwn(approval.company)}\n` +
    `*Position:* ${escapeSlackMrkdwn(approval.job_title)}\n` +
    `*Platform:* ${escapeSlackMrkdwn(approval.platform)}\n` +
    `*Match Score:* ${approval.match_score}/100\n` +
    `*Status:* ${escapeSlackMrkdwn(approval.status)}`
  );
}
