import {
  approveApplication,
  rejectApplication,
  viewApplicationDetails,
} from './application-actions.js';
import { completeRememberMfa } from '../remember/remember-mfa.js';
import { refreshRememberSession } from '../remember/remember-session.js';
import { respondToSlackResponseUrl, sendSlackNotification } from './delivery.js';
import { escapeSlackMrkdwn } from './formatters.js';

export const SLACK_MFA_PUSHBULLET_TIMEOUT_MS = 15_000;

/**
 * @typedef {{
 *   prepare(query: string): {
 *     bind(...values: unknown[]): {
 *       run(): Promise<{ meta?: { changes?: number } }>;
 *       first(): Promise<Record<string, unknown> | null>;
 *       all?(): Promise<{ results?: unknown[] }>;
 *     };
 *     all?(): Promise<{ results?: unknown[] }>;
 *   };
 * }} D1DatabaseLike
 */

/**
 * @typedef {{
 *   put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
 * }} KvNamespaceLike
 */

/**
 * @typedef {Object} NotificationCommandService
 * @property {{
 *   JOB_DB: D1DatabaseLike;
 *   SESSIONS: KvNamespaceLike;
 *   REMEMBER_DEVICE_ID?: string;
 *   ENCRYPTION_KEY?: string;
 *   RESUME_SYNC_WORKFLOW?: { create(options?: { params?: unknown }): Promise<{ id: string }> };
 *   [key: string]: unknown;
 * }} env
 * @property {string} [slackWebhookUrl]
 * @property {string} [slackBotToken]
 * @property {string} [slackChannelId]
 * @property {import('./delivery.js').RateLimiterLike} rateLimiter
 */

/**
 * @typedef {{
 *   action_id?: string;
 *   value?: string;
 *   [key: string]: unknown;
 * }} SlackBlockAction
 */

/**
 * @typedef {{
 *   type?: string;
 *   actions?: SlackBlockAction[];
 *   response_url?: string;
 *   channel?: { id?: string };
 *   user?: { id?: string };
 *   message?: { ts?: string };
 *   [key: string]: unknown;
 * }} SlackInteractionPayload
 */

/**
 * @typedef {{
 *   channel_id?: string;
 *   response_url?: string;
 *   command?: string;
 *   text?: string;
 *   [key: string]: unknown;
 * }} SlackCommandPayload
 */

/**
 * @param {NotificationCommandService} service
 * @param {SlackCommandPayload | null | undefined} payload
 * @param {string} text
 * @returns {Promise<unknown>}
 */
async function replyToCommand(service, payload, text) {
  if (payload?.response_url) {
    return respondToSlackResponseUrl(payload.response_url, {
      response_type: 'ephemeral',
      text,
    });
  }
  return sendSlackNotification(
    service,
    { text },
    payload?.channel_id ? { channel: payload.channel_id } : undefined
  );
}

/**
 * @param {NotificationCommandService} service
 * @param {string} command
 * @param {string[]} args
 * @param {SlackCommandPayload} [payload]
 * @returns {Promise<unknown>}
 */
export async function handleSlackCommand(service, command, args, payload = {}) {
  const normalized = (command || '').trim().replace(/^\//, '').toLowerCase();

  switch (normalized) {
    case 'status':
      return handleStatusCommand(service, payload);
    case 'pending':
      return handlePendingCommand(service, payload);
    case 'approve':
      return handleApproveCommand(service, payload, args);
    case 'reject':
      return handleRejectCommand(service, payload, args);
    case 'mfa':
    case 'remember_mfa':
    case 'remember-mfa':
      return handleRememberMfaCommand(service, payload, args);
    case 'help':
      return handleHelpCommand(service, payload);
    default:
      return replyToCommand(
        service,
        payload,
        `Unknown command: ${command}\nUse /help for available commands.`
      );
  }
}

const EXPLICIT_ACTION_IDS = new Map([
  ['approve_application', 'approve'],
  ['reject_application', 'reject'],
  ['view_application', 'view'],
]);

/**
 * @param {SlackBlockAction} firstAction
 * @returns {{ action: string; applicationId: string } | null}
 */
function parseActionChoice(firstAction) {
  const actionId = typeof firstAction.action_id === 'string' ? firstAction.action_id.trim() : '';
  const rawValue = typeof firstAction.value === 'string' ? firstAction.value.trim() : '';
  if (!rawValue) return null;

  const explicitAction = EXPLICIT_ACTION_IDS.get(actionId);
  if (explicitAction) {
    return { action: explicitAction, applicationId: rawValue };
  }

  if (rawValue.includes(':')) {
    const [prefix, ...rest] = rawValue.split(':');
    const applicationId = rest.join(':');
    if (prefix && applicationId) {
      return { action: prefix, applicationId };
    }
    return null;
  }

  if (actionId.startsWith('approve')) return { action: 'approve', applicationId: rawValue };
  if (actionId.startsWith('reject')) return { action: 'reject', applicationId: rawValue };
  if (actionId.startsWith('view')) return { action: 'view', applicationId: rawValue };
  return actionId ? { action: actionId, applicationId: rawValue } : null;
}

/**
 * @param {NotificationCommandService} service
 * @param {SlackInteractionPayload | null | undefined} payload
 * @returns {Promise<unknown>}
 */
export async function handleSlackInteraction(service, payload) {
  const firstAction = Array.isArray(payload?.actions) ? payload.actions[0] : null;
  if (!firstAction || typeof firstAction !== 'object') {
    return { handled: false, reason: 'invalid_action_payload' };
  }

  const parsed = parseActionChoice(firstAction);
  if (!parsed) {
    return { handled: false, reason: 'invalid_action_payload' };
  }

  const { action, applicationId } = parsed;
  const channelId = payload?.channel?.id;
  const messageTs = typeof payload?.message?.ts === 'string' ? payload.message.ts : undefined;

  /** @type {{ success: boolean; message: string; dispatched?: boolean; workflowInstanceId?: string }} */
  let result;
  switch (action) {
    case 'approve':
      result = await approveApplication(service, applicationId, { messageTs, channelId });
      break;
    case 'reject':
      result = await rejectApplication(service, applicationId);
      break;
    case 'view':
      result = await viewApplicationDetails(
        service,
        applicationId,
        channelId ? { channel: channelId } : undefined
      );
      break;
    default:
      return { handled: false, reason: 'unknown_action' };
  }

  const shouldLockOriginal = result.success && (action === 'approve' || action === 'reject');
  if (payload?.response_url) {
    await respondToSlackResponseUrl(payload.response_url, {
      response_type: shouldLockOriginal ? 'in_channel' : 'ephemeral',
      replace_original: shouldLockOriginal,
      text: result.message,
      ...(shouldLockOriginal
        ? {
            blocks: [
              {
                type: 'section',
                text: { type: 'mrkdwn', text: result.message },
              },
            ],
          }
        : {}),
    });
  } else {
    await sendSlackNotification(
      service,
      { text: result.message },
      {
        ...(channelId ? { channel: channelId } : {}),
        ...(messageTs ? { threadTs: messageTs } : {}),
      }
    );
  }

  return { handled: true, action, applicationId, result };
}

/**
 * @param {NotificationCommandService} service
 * @param {SlackCommandPayload} [payload]
 * @returns {Promise<unknown>}
 */
export async function handleStatusCommand(service, payload = {}) {
  try {
    const today = new Date().toISOString().split('T')[0];

    const stats = await service.env.JOB_DB.prepare(
      `
        SELECT
          COUNT(*) as total,
          SUM(CASE WHEN status = 'applied' THEN 1 ELSE 0 END) as applied,
          SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed
        FROM applications
        WHERE date(applied_at) = date(?)
           OR (status = 'failed' AND date(updated_at) = date(?))
      `
    )
      .bind(today, today)
      .first();

    let pendingCount = Number(stats?.pending ?? 0);
    try {
      const pendingRow = await service.env.JOB_DB.prepare(
        'SELECT COUNT(*) as count FROM approval_requests WHERE status = ?'
      )
        .bind('pending')
        .first();
      if (pendingRow && (pendingRow.count !== undefined || pendingRow.pending !== undefined)) {
        pendingCount = Number(pendingRow.count ?? pendingRow.pending ?? 0);
      }
    } catch {
      // Fall back to stats.pending when approval_requests is unavailable in legacy tests.
    }

    const text =
      `📊 *Today's Applications (${today})*\n\n` +
      `*Total:* ${stats?.total || 0}\n` +
      `*Applied:* ${stats?.applied || 0}\n` +
      `*Pending Approval:* ${pendingCount}\n` +
      `*Failed:* ${stats?.failed || 0}`;

    return replyToCommand(service, payload, text);
  } catch (error) {
    console.error('[NotificationService] Status command error:', error);
    return replyToCommand(service, payload, '❌ Failed to fetch status. Please try again later.');
  }
}

/**
 * @param {NotificationCommandService} service
 * @param {SlackCommandPayload | undefined} payload
 * @param {string[]} args
 * @returns {Promise<unknown>}
 */
export async function handleApproveCommand(service, payload, args) {
  /** @type {string} */
  const applicationId = args[0];
  if (!applicationId) {
    return replyToCommand(service, payload, '⚠️ Usage: /approve <application_id>');
  }

  const result = await approveApplication(
    service,
    applicationId,
    payload?.channel_id ? { channelId: payload.channel_id } : undefined
  );
  return replyToCommand(service, payload, result.message);
}

/**
 * @param {NotificationCommandService} service
 * @param {SlackCommandPayload | undefined} payload
 * @param {string[]} args
 * @returns {Promise<unknown>}
 */
export async function handleRejectCommand(service, payload, args) {
  /** @type {string} */
  const applicationId = args[0];
  if (!applicationId) {
    return replyToCommand(service, payload, '⚠️ Usage: /reject <application_id>');
  }

  const result = await rejectApplication(service, applicationId);
  return replyToCommand(service, payload, result.message);
}

/**
 * Start a Remember session refresh / SMS MFA OTP or verify a pending code from Slack without
 * echoing the OTP code.
 * @param {NotificationCommandService} service
 * @param {SlackCommandPayload | undefined} payload
 * @param {string[]} args
 * @returns {Promise<unknown>}
 */
export async function handleRememberMfaCommand(service, payload, args) {
  const input = typeof args[0] === 'string' ? args[0].trim() : '';
  if (!input) {
    return replyToCommand(service, payload, '⚠️ Usage: /mfa start | <4-8 digit code> [--no-sync]');
  }
  const flag = typeof args[1] === 'string' ? args[1].trim().toLowerCase() : '';
  if (flag && flag !== '--no-sync' && flag !== 'no-sync') {
    return replyToCommand(service, payload, '⚠️ Usage: /mfa start | <4-8 digit code> [--no-sync]');
  }
  const skipSync = flag === '--no-sync' || flag === 'no-sync';

  try {
    if (input.toLowerCase() === 'start' || input.toLowerCase() === 'refresh') {
      const remEnv = /** @type {import('../remember/remember-session.js').RememberEnv} */ (
        /** @type {unknown} */ (service.env)
      );
      const r = await refreshRememberSession(remEnv, {
        pushbulletWait: {
          timeoutMs: SLACK_MFA_PUSHBULLET_TIMEOUT_MS,
          intervalMs: 2_000,
          requestTimeoutMs: 4_000,
        },
      });
      if (r.ok) {
        const viaPushbullet = r.mfaCompleted ? ' via Pushbullet MFA' : '';
        return replyToCommand(
          service,
          payload,
          `✅ Remember session refreshed${viaPushbullet} (${r.key}).`
        );
      }
      if (r.mfaInitiated) {
        const phoneSuffix = r.maskedPhone ? ` (${r.maskedPhone})` : '';
        return replyToCommand(
          service,
          payload,
          `📱 Remember SMS OTP challenge active${phoneSuffix}. Reply \`/mfa <code>\`.`
        );
      }
      return replyToCommand(
        service,
        payload,
        `❌ Remember refresh failed (${r.code || 'ERROR'}): ${r.error}`
      );
    }

    const mfaEnv = /** @type {import('../remember/remember-mfa.js').RememberMfaEnv} */ (
      /** @type {unknown} */ (service.env)
    );
    const result = await completeRememberMfa(mfaEnv, input);
    if (!result.ok) {
      return replyToCommand(
        service,
        payload,
        `❌ Remember MFA failed (${result.code}): ${result.error}`
      );
    }

    let syncDetail = '';
    const syncWorkflow = service.env.RESUME_SYNC_WORKFLOW;
    if (skipSync) {
      syncDetail = ' (sync skipped)';
    } else if (syncWorkflow) {
      try {
        const instance = await syncWorkflow.create({
          params: { platforms: ['remember'], dryRun: false, source: 'remember-mfa' },
        });
        syncDetail = `\n🔄 Remember resume sync started: \`${instance.id}\``;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        syncDetail = `\n⚠️ Session stored, but resume sync start failed: ${message}`;
      }
    }

    return replyToCommand(
      service,
      payload,
      `✅ Remember MFA verified and session saved (${result.key}).${syncDetail}`
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return replyToCommand(service, payload, `❌ Remember MFA error: ${message}`);
  }
}

/**
 * @param {NotificationCommandService} service
 * @param {SlackCommandPayload} [payload]
 * @returns {Promise<unknown>}
 */
export async function handlePendingCommand(service, payload = {}) {
  try {
    const stmt = service.env.JOB_DB.prepare(
      `SELECT id, company, job_title, platform, match_score
       FROM approval_requests
       WHERE status = 'pending'
       ORDER BY created_at DESC
       LIMIT 10`
    );
    const response = typeof stmt.all === 'function' ? await stmt.all() : { results: [] };
    const rows = Array.isArray(response?.results)
      ? /** @type {Array<Record<string, unknown>>} */ (response.results)
      : [];
    if (rows.length === 0) {
      return replyToCommand(service, payload, '✅ 대기 중인 승인 요청이 없습니다.');
    }
    const lines = rows.map(
      (row) =>
        `• \`${escapeSlackMrkdwn(String(row.id ?? ''))}\` — ${escapeSlackMrkdwn(String(row.company ?? ''))} / ${escapeSlackMrkdwn(String(row.job_title ?? ''))} (${escapeSlackMrkdwn(String(row.platform ?? ''))}, ${row.match_score}점)`
    );
    return replyToCommand(
      service,
      payload,
      `⏳ *승인 대기 목록 (${rows.length}건)*\n\n${lines.join('\n')}`
    );
  } catch (error) {
    console.error('[NotificationService] Pending command error:', error);
    return replyToCommand(service, payload, '❌ 승인 대기 목록 조회에 실패했습니다.');
  }
}

/**
 * @param {NotificationCommandService} service
 * @param {SlackCommandPayload} [payload]
 * @returns {Promise<unknown>}
 */
export async function handleHelpCommand(service, payload = {}) {
  const text =
    '🤖 *Job Automation Bot Commands*\n\n' +
    "*/status* - Show today's applications\n" +
    '*/pending* - List pending approval requests\n' +
    '*/approve <id>* - Approve pending application & start auto-apply\n' +
    '*/reject <id>* - Reject pending application\n' +
    '*/mfa start | <code> [--no-sync]* - Request Remember SMS OTP or verify and trigger live sync\n' +
    '*/help* - Show this help message';

  return replyToCommand(service, payload, text);
}
