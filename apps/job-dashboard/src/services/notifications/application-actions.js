import { escapeSlackMrkdwn, formatSlackLink } from './formatters.js';
import { sendSlackNotification } from './delivery.js';

/**
 * @typedef {{
 *   id?: string;
 *   workflow_id?: string;
 *   job_id?: string;
 *   company?: string;
 *   position?: string;
 *   source?: string;
 *   status?: string;
 *   applied_at?: string;
 *   job_title?: string;
 *   platform?: string;
 *   match_score?: number | string;
 *   approval_metadata?: string | null;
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
 *   env: {
 *     JOB_DB: ActionDb;
 *     APPLICATION_WORKFLOW?: { create(options: { id?: string; params: Record<string, unknown> }): Promise<{ id: string }> };
 *   };
 *   slackWebhookUrl?: string;
 *   slackBotToken?: string;
 *   slackChannelId?: string;
 *   rateLimiter: import('./delivery.js').RateLimiterLike;
 * }} ActionService
 *
 * @typedef {{
 *   ok: true;
 *   source: 'approval_requests' | 'applications';
 * }
 *   | { ok: false; reason: 'already_decided'; currentStatus: string }
 *   | { ok: false; reason: 'not_found' }} DecisionOutcome
 *
 * @typedef {{
 *   messageTs?: string;
 *   channelId?: string;
 * }} ActionContext
 */

/**
 * @param {unknown} raw
 * @returns {Record<string, unknown>}
 */
function parseMetadata(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? /** @type {Record<string, unknown>} */ (parsed)
      : {};
  } catch {
    return {};
  }
}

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
  if (approval.meta?.changes) return { ok: true, source: 'approval_requests' };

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
  if (application.meta?.changes) return { ok: true, source: 'applications' };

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
 * Builds a deterministic Cloudflare Workflow instance ID (<= 90 chars) for Slack approvals.
 * Preserves readable IDs when short and appends a SHA-256 suffix when truncating so long IDs
 * cannot collide onto the same workflow instance.
 * @param {string} applicationId
 * @returns {Promise<string>}
 */
async function buildSlackApproveWorkflowId(applicationId) {
  const sanitized = applicationId.replace(/[^a-zA-Z0-9_-]/g, '-');
  if (sanitized.length <= 75) {
    return `slack-approve-${sanitized}`;
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(applicationId));
  const hash = Array.from(new Uint8Array(digest))
    .slice(0, 6)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  return `slack-approve-${sanitized.slice(0, 62)}-${hash}`;
}

/**
 * @param {ActionService} service
 * @param {string} applicationId
 * @param {ActionContext} [context]
 * @returns {Promise<{ success: boolean; message: string; dispatched?: boolean; workflowInstanceId?: string }>}
 */
export async function approveApplication(service, applicationId, context = {}) {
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

    if (outcome.source === 'approval_requests' && service.env?.APPLICATION_WORKFLOW?.create) {
      const row = await service.env.JOB_DB.prepare(
        'SELECT id, workflow_id, job_id, job_title, company, platform, match_score, approval_metadata FROM approval_requests WHERE id = ?'
      )
        .bind(applicationId)
        .first();
      if (row) {
        const meta = parseMetadata(row.approval_metadata);
        if (meta.dryRun === true) {
          return {
            success: true,
            dispatched: false,
            message: `✅ Dry-run 승인 요청 ${applicationId}이(가) 승인 처리되었습니다 (실제 지원 미실행).`,
          };
        }
        const canDispatchImmediately =
          meta.approvalMode === 'slack-immediate' ||
          String(row.workflow_id || '').startsWith('discovery-');
        if (!canDispatchImmediately) {
          return {
            success: true,
            dispatched: false,
            message: `✅ 승인 완료 (${applicationId}) — 기존 대기 워크플로우가 실행 시점에 처리합니다.`,
          };
        }
        const candidate = {
          id: String(row.job_id || applicationId),
          sourceId: String(row.job_id || applicationId),
          source: String(row.platform || 'wanted'),
          company: String(row.company || 'Unknown'),
          position: String(row.job_title || ''),
          matchScore: Number(row.match_score ?? 0),
          sourceUrl: typeof meta.sourceUrl === 'string' ? meta.sourceUrl : '',
          applicationUrl:
            typeof meta.applicationUrl === 'string'
              ? meta.applicationUrl
              : typeof meta.sourceUrl === 'string'
                ? meta.sourceUrl
                : '',
          location: typeof meta.location === 'string' ? meta.location : '',
          description: typeof meta.description === 'string' ? meta.description : '',
          ...(meta.llmScreening ? { llmScreening: meta.llmScreening } : {}),
          ...(typeof meta.sourceRecordId === 'string'
            ? { sourceRecordId: meta.sourceRecordId }
            : {}),
        };
        const workflowId = await buildSlackApproveWorkflowId(applicationId);
        /** @type {{ id: string }} */
        let instance;
        try {
          instance = await service.env.APPLICATION_WORKFLOW.create({
            id: workflowId,
            params: {
              triggerType: 'slack-approval',
              source: 'slack',
              approvalId: applicationId,
              platforms: [candidate.source],
              candidates: [candidate],
              dryRun: false,
              explicitSubmit: true,
              submitOptIn: true,
              autoApprove: false,
              ...(context.messageTs ? { slackThreadTs: context.messageTs } : {}),
              ...(context.channelId ? { slackChannelId: context.channelId } : {}),
            },
          });
        } catch (dispatchError) {
          await service.env.JOB_DB.prepare(
            `UPDATE approval_requests
             SET status = 'pending', reviewed_by = NULL, reviewed_at = NULL, updated_at = datetime('now')
             WHERE id = ? AND status = 'approved'`
          )
            .bind(applicationId)
            .run();
          throw dispatchError;
        }
        return {
          success: true,
          dispatched: true,
          workflowInstanceId: instance.id,
          message: `⏳ 승인 완료 — Gemini LLM 자동지원 실행 중... (${escapeSlackMrkdwn(candidate.company)} / ${escapeSlackMrkdwn(candidate.position)}, Workflow: \`${instance.id}\`)`,
        };
      }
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

    if (outcome.source === 'approval_requests') {
      const row = await service.env.JOB_DB.prepare(
        'SELECT approval_metadata FROM approval_requests WHERE id = ?'
      )
        .bind(applicationId)
        .first();
      const meta = parseMetadata(row?.approval_metadata);
      if (typeof meta.sourceRecordId === 'string' && meta.sourceRecordId.trim()) {
        await service.env.JOB_DB.prepare(
          "UPDATE job_search_results SET status = 'dismissed', updated_at = datetime('now') WHERE id = ?"
        )
          .bind(meta.sourceRecordId.trim())
          .run();
      }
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
        'SELECT id, job_title, company, platform, match_score, status, approval_metadata FROM approval_requests WHERE id = ?'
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
  const meta = parseMetadata(approval.approval_metadata);
  const screening =
    meta.llmScreening && typeof meta.llmScreening === 'object'
      ? /** @type {{ fitScore?: number; recommendation?: string; summary?: string; reasons?: string[]; concerns?: string[]; tailoredAngle?: string }} */ (
          meta.llmScreening
        )
      : null;
  const sourceUrl =
    typeof meta.sourceUrl === 'string' && meta.sourceUrl.trim() ? meta.sourceUrl.trim() : '';
  const lines = [
    '📋 *Approval Request Details*',
    '',
    `*ID:* \`${escapeSlackMrkdwn(approval.id)}\``,
    `*Company:* ${escapeSlackMrkdwn(approval.company)}`,
    `*Position:* ${escapeSlackMrkdwn(approval.job_title)}`,
    `*Platform:* ${escapeSlackMrkdwn(approval.platform)}`,
    `*Match Score:* ${approval.match_score}/100${screening?.fitScore != null ? ` | *Gemini:* ${screening.fitScore}/100` : ''}`,
    `*Status:* ${escapeSlackMrkdwn(approval.status)}`,
  ];
  if (sourceUrl) lines.push(`*URL:* ${formatSlackLink(sourceUrl, '공고 보기')}`);
  if (screening?.summary) lines.push('', `*요약:* ${escapeSlackMrkdwn(screening.summary)}`);
  if (Array.isArray(screening?.reasons) && screening.reasons.length > 0) {
    lines.push(`*강점:* ${screening.reasons.map((r) => escapeSlackMrkdwn(r)).join(', ')}`);
  }
  if (Array.isArray(screening?.concerns) && screening.concerns.length > 0) {
    lines.push(`*주의:* ${screening.concerns.map((c) => escapeSlackMrkdwn(c)).join(', ')}`);
  }
  if (screening?.tailoredAngle) {
    lines.push(`*맞춤 강조점:* ${escapeSlackMrkdwn(screening.tailoredAngle)}`);
  }
  return lines.join('\n');
}
