import { NotificationService } from '../../services/notifications.js';
import { NotificationEvent } from '../../services/notifications/constants.js';
import {
  hasSuccessfulReceipt,
  saveDeliveryReceipt,
} from '../../services/notifications/history-preferences.js';
import { isCliproxyConfigured } from '../../services/llm/cliproxy-gemini.js';
import { generateGroundedCoverLetter } from '../../services/llm/form-filler.js';
import { loadMatchingConfig } from './matching-config.js';

/**
 * @typedef {{
 *   name?: string;
 * }} ResumeSkillItem
 *
 * @typedef {{
 *   items?: ResumeSkillItem[];
 * }} ResumeSkillCategory
 *
 * @typedef {{
 *   company?: string;
 *   role?: string;
 * }} ResumeCareerItem
 *
 * @typedef {{
 *   skills?: Record<string, ResumeSkillCategory>;
 *   careers?: ResumeCareerItem[];
 * }} ResumeData
 *
 * @typedef {{
 *   run(model: string, options: {
 *     messages: Array<{ role: string; content: string }>;
 *     max_tokens?: number;
 *   }): Promise<{ response?: string }>;
 * }} AiBinding
 *
 * @typedef {{
 *   prepare(query: string): {
 *     bind(...values: unknown[]): {
 *       first(): Promise<{ data?: string; [key: string]: unknown } | null>;
 *       run?: () => Promise<unknown>;
 *     };
 *     all?: () => Promise<{ results?: Array<Record<string, unknown>> }>;
 *   };
 * }} ResumeDbBinding
 *
 * @typedef {import('../../services/notifications.js').NotificationEnv & {
 *   AI?: AiBinding;
 *   JOB_DB: ResumeDbBinding;
 *   [key: string]: unknown;
 * }} ProfileEnv
 *
 * @typedef {{
 *   sent: boolean;
 *   reason?: string;
 *   waitTime?: number;
 *   retryChannels?: string[];
 * }} NotificationDispatchResult
 *
 * @typedef {{
 *   persisted: boolean;
 *   result: Record<string, unknown>;
 * }} DeliveredChannelReceipt
 *
 * @typedef {{
 *   env: ProfileEnv;
 *   sendApprovalRequestNotification?: (
 *     workflowId: string,
 *     requestId: string,
 *     job: JobProfile,
 *     options?: { channels?: string[]; deliveredChannels?: Map<string, DeliveredChannelReceipt> }
 *   ) => Promise<NotificationDispatchResult | void>;
 * }} ProfileContext
 *
 * @typedef {{
 *   position: string;
 *   company: string;
 *   source: string;
 *   description?: string;
 *   matchScore?: number | string;
 *   title?: string;
 *   platform?: string;
 *   [key: string]: unknown;
 * }} JobProfile
 */

/**
 * @param {ProfileContext} ctx
 * @param {JobProfile} job
 * @returns {Promise<string>}
 */
export async function generateCoverLetter(ctx, job) {
  if (isCliproxyConfigured(ctx.env)) {
    try {
      const result = await generateGroundedCoverLetter(ctx.env, { job });
      if (result.text) {
        return result.text;
      }
    } catch (error) {
      console.error(
        'Cliproxy Gemini cover letter generation failed:',
        error instanceof Error ? error.message : String(error)
      );
    }
  }

  if (ctx.env.AI) {
    try {
      const resume = await getStoredResume(ctx);
      const prompt = buildCoverLetterPrompt(ctx, job, resume);

      const response = await ctx.env.AI.run('@cf/meta/llama-3.3-70b-instruct-fp8-fast', {
        messages: [
          {
            role: 'system',
            content:
              'You are a professional cover letter writer. Write concise, compelling cover letters. Match the language of the job posting. Keep it under 300 words.',
          },
          { role: 'user', content: prompt },
        ],
        max_tokens: 512,
      });

      if (response?.response) {
        return response.response;
      }
    } catch (error) {
      console.error(
        'Workers AI cover letter generation failed:',
        error instanceof Error ? error.message : String(error)
      );
    }
  }

  return getTemplateCoverLetter(ctx, job);
}

/**
 * @param {ProfileContext} _ctx
 * @param {JobProfile} job
 * @param {{ skills?: string; experience?: string } | null} resume
 * @returns {string}
 */
export function buildCoverLetterPrompt(_ctx, job, resume) {
  const isKorean = ['wanted', 'jobkorea', 'saramin', 'remember'].includes(job.source);
  const lang = isKorean ? 'Korean' : 'English';

  let prompt = `Write a cover letter in ${lang} for:\n`;
  prompt += `- Position: ${job.position}\n`;
  prompt += `- Company: ${job.company}\n`;
  if (job.description) prompt += `- Job Description: ${job.description.substring(0, 500)}\n`;
  if (resume?.skills) prompt += `- My Skills: ${resume.skills}\n`;
  if (resume?.experience) prompt += `- My Experience: ${resume.experience}\n`;
  prompt += '\nKeep it professional, concise, and specific to this role.';

  return prompt;
}

/**
 * @param {ProfileContext} _ctx
 * @param {JobProfile} job
 * @returns {string}
 */
export function getTemplateCoverLetter(_ctx, job) {
  const isKorean = ['wanted', 'jobkorea', 'saramin', 'remember'].includes(job.source);
  if (isKorean) {
    return `${job.company}의 ${job.position} 포지션에 지원합니다. 해당 직무에 대한 강한 관심과 관련 경험을 바탕으로 기여하고 싶습니다.`;
  }

  return `I am excited to apply for the ${job.position} position at ${job.company}. I am confident my skills and experience make me a strong candidate for this role.`;
}

/**
 * @param {ProfileContext} ctx
 * @param {string} resumeId
 * @returns {Promise<{ data?: string; [key: string]: unknown } | null>}
 */
export async function getResume(ctx, resumeId) {
  const resume = await ctx.env.JOB_DB.prepare('SELECT * FROM resumes WHERE id = ?')
    .bind(resumeId)
    .first();
  return resume;
}

/**
 * @param {ProfileContext} ctx
 * @returns {Promise<{ skills: string; experience: string } | null>}
 */
export async function getStoredResume(ctx) {
  try {
    const master = await getResume(ctx, 'master');
    return master?.data ? summarizeResumeForPrompt(JSON.parse(master.data)) : null;
  } catch (error) {
    console.warn(
      'Master resume unavailable for cover letter prompt:',
      error instanceof Error ? error.message : String(error)
    );
    return null;
  }
}

/**
 * @param {ResumeData} data
 * @returns {{ skills: string; experience: string }}
 */
function summarizeResumeForPrompt(data) {
  const skills = Object.values(data.skills || {})
    .flatMap((category) => category.items || [])
    .map((item) => item.name)
    .filter(Boolean)
    .join(', ');
  const experience = (data.careers || [])
    .map((career) => [career.company, career.role].filter(Boolean).join(' '))
    .filter(Boolean)
    .join('; ');
  return { skills, experience };
}

/**
 * @param {ProfileContext} ctx
 * @returns {Promise<import('./matching-config.js').MatchingConfig>}
 */
export async function getMatchingConfig(ctx) {
  return loadMatchingConfig(ctx.env);
}

/**
 * @param {ProfileContext} ctx
 * @param {string} _workflowId
 * @param {string} requestId
 * @param {Record<string, unknown>} job
 * @param {{ channels?: string[]; deliveredChannels?: Map<string, DeliveredChannelReceipt> }} [options]
 * @returns {Promise<NotificationDispatchResult>}
 */
export async function sendApprovalRequestNotification(
  ctx,
  _workflowId,
  requestId,
  job,
  options = {}
) {
  const notificationService = new NotificationService(ctx.env);
  await notificationService.ensurePreferencesLoaded();
  if (!notificationService.isEnabled(NotificationEvent.APPROVAL_REQUIRED)) {
    return { sent: false, reason: 'disabled' };
  }
  const baseChannels =
    options.channels || notificationService.getChannels(NotificationEvent.APPROVAL_REQUIRED);
  if (baseChannels.length === 0) {
    return { sent: false, reason: 'not_configured' };
  }
  /** @type {string[]} */
  const pendingChannels = [];
  const checkReceipts = Boolean(ctx.env?.JOB_DB && requestId);
  for (const ch of baseChannels) {
    const state = options.deliveredChannels?.get(ch);
    if (state) {
      if (!state.persisted && requestId) {
        await saveDeliveryReceipt(ctx.env?.JOB_DB, {
          id: `approval-channel:${requestId}:${ch}`,
          eventType: `approval_${ch}`,
          data: { requestId },
          channels: [ch],
          status: 'success',
          results: { [ch]: state.result },
        });
        state.persisted = true;
      }
      continue;
    }
    if (
      checkReceipts &&
      (await hasSuccessfulReceipt(ctx.env.JOB_DB, `approval-channel:${requestId}:${ch}`))
    ) {
      options.deliveredChannels?.set(ch, { persisted: true, result: { sent: true } });
      continue;
    }
    pendingChannels.push(ch);
  }
  if (pendingChannels.length === 0) {
    return { sent: true };
  }

  const result = /** @type {Record<string, unknown> | null | undefined} */ (
    await notificationService.sendApprovalRequest(
      job,
      /** @type {number} */ (job.matchScore),
      requestId,
      { channels: pendingChannels }
    )
  );
  if (!result) {
    return { sent: true };
  }
  if (result.reason === 'disabled') {
    return { sent: false, reason: 'disabled' };
  }
  const results = /** @type {Record<string, unknown> | undefined} */ (result.results);
  const slackResult =
    /** @type {{ sent?: boolean; reason?: string; waitTime?: number; error?: string } | undefined} */ (
      results?.slack
    );
  const webhookResult =
    /** @type {{ sent?: boolean; reason?: string; error?: string } | undefined} */ (
      results?.webhook
    );
  const slackFailed = Boolean(
    slackResult && slackResult.sent === false && slackResult.reason !== 'not_configured'
  );
  const webhookFailed = Boolean(
    webhookResult && webhookResult.sent === false && webhookResult.reason !== 'not_configured'
  );

  /** @type {Array<[string, { sent?: boolean } | undefined]>} */
  const dispatched = [
    ['slack', slackResult],
    ['webhook', webhookResult],
  ];
  /** @type {Array<[string, DeliveredChannelReceipt]>} */
  const pendingPersistence = [];
  for (const [ch, chResult] of dispatched) {
    if (chResult?.sent !== true) continue;
    const state = {
      persisted: !requestId,
      result: /** @type {Record<string, unknown>} */ (chResult),
    };
    options.deliveredChannels?.set(ch, state);
    if (requestId) {
      pendingPersistence.push([ch, state]);
    }
  }
  for (const [ch, state] of pendingPersistence) {
    await saveDeliveryReceipt(ctx.env?.JOB_DB, {
      id: `approval-channel:${requestId}:${ch}`,
      eventType: `approval_${ch}`,
      data: { requestId },
      channels: [ch],
      status: 'success',
      results: { [ch]: state.result },
    });
    state.persisted = true;
  }

  if (!slackFailed && !webhookFailed) {
    return slackResult?.sent || webhookResult?.sent || result.sent
      ? { sent: true }
      : { sent: false, reason: 'not_configured' };
  }

  if (
    slackFailed &&
    !webhookFailed &&
    slackResult &&
    slackResult.reason === 'rate_limited' &&
    typeof slackResult.waitTime === 'number' &&
    slackResult.waitTime > 0
  ) {
    return {
      sent: false,
      reason: 'rate_limited',
      waitTime: slackResult.waitTime,
      retryChannels: ['slack'],
    };
  }

  if (slackFailed && slackResult) {
    throw new Error(
      `Approval notification delivery failed (${slackResult.reason || 'unknown'}): ${slackResult.error || 'unknown error'}`
    );
  }
  throw new Error(
    `Approval webhook delivery failed (${webhookResult?.reason || 'unknown'}): ${webhookResult?.error || 'unknown error'}`
  );
}

/**
 * @param {ProfileContext} ctx
 * @param {string} message
 * @returns {Promise<void>}
 */
export async function sendNotification(ctx, message) {
  const notificationService = new NotificationService(ctx.env);
  const result = await notificationService.sendSlackNotification({ text: message });
  if (
    result &&
    result.sent === false &&
    result.reason !== 'not_configured' &&
    result.reason !== 'disabled'
  ) {
    throw new Error(
      `Slack notification delivery failed (${result.reason || 'unknown'}): ${result.error || 'unknown error'}`
    );
  }
}
