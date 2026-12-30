import { DISABLED_PLATFORMS } from '../../handlers/auto-apply/constants.js';
import { isCompanyAlreadyApplied } from '../../handlers/auto-apply/duplicate-company.js';
import { escapeSlackMrkdwn, formatSlackLink } from '../../services/notifications.js';
import { notifyDefectBestEffort } from '../../services/t3-defect-webhook/index.js';
import { processApprovalGates } from './approval-gates.js';
import { attachWorkflowApproval } from './application-submission-gates.js';
import { submitApprovedApplications } from './application-submissions.js';
import { normalizeApplicationPlatform } from './application-platform-catalog.js';
import { isExternalAtsPlatform, normalizeApplicationPlatforms } from './platforms.js';
import {
  checkDailyLimits,
  initializeWorkflow,
  scoreWorkflowJobs,
  screenWorkflowJobsWithLlm,
  searchWorkflowJobs,
} from './job-search-and-scoring.js';
import { createWorkflowRecord, completeWorkflow } from './workflow-records.js';
import {
  createNotificationService,
  notifyCompletion,
  runRateLimitedNotificationStep,
} from './workflow-notifications.js';
import {
  completeAtDailyLimit,
  completeWithoutJobs,
  persistFailedWorkflow,
} from './workflow-terminal.js';

/**
 * @param {import('../application.js').ApplicationWorkflow} ctx
 * @param {import('cloudflare:workers').WorkflowEvent<import('../application.js').ApplicationWorkflowParams>} event
 * @param {import('cloudflare:workers').WorkflowStep} step
 * @returns {Promise<Record<string, unknown>>}
 */
export async function runApplicationWorkflow(ctx, event, step) {
  const {
    triggerType = 'manual',
    platforms: requestedPlatforms,
    searchCriteria = {},
    resumeId = 'default',
    autoApprove = false,
    autoApproveThreshold = 75,
    minMatchScore = 60,
    maxDailyApplications = 10,
    dryRun = true,
    atsStub = false,
    explicitSubmit = false,
    submitOptIn = false,
    approvalId,
    approvalMode: requestedApprovalMode,
    slackThreadTs,
    slackChannelId,
    candidates = [],
    _eventData = {},
  } = event.payload;

  const isSlackApproval =
    triggerType === 'slack-approval' && typeof approvalId === 'string' && approvalId.trim() !== '';
  const workflow = createWorkflowRecord(event, triggerType);
  const notificationService = createNotificationService(ctx);

  if (isSlackApproval) {
    return runSlackApprovedSubmission(ctx, step, workflow, notificationService, {
      approvalId: approvalId.trim(),
      resumeId,
      dryRun,
      slackThreadTs: typeof slackThreadTs === 'string' ? slackThreadTs : undefined,
      slackChannelId: typeof slackChannelId === 'string' ? slackChannelId : undefined,
    });
  }

  const approvalMode = resolveApprovalMode(requestedApprovalMode, ctx.env, {
    dryRun,
    triggerType,
  });
  const explicitCandidates = normalizeWorkflowCandidates(candidates);
  const platformInput = explicitCandidates.length
    ? Array.isArray(requestedPlatforms) && requestedPlatforms.length
      ? requestedPlatforms
      : [...new Set(explicitCandidates.map((job) => job.source).filter(Boolean))]
    : requestedPlatforms || ['wanted'];
  /** @type {string[] & { payload?: typeof _eventData }} */
  const platforms = normalizeApplicationPlatforms(platformInput, { atsStub, dryRun });
  const criteria = atsStub ? { ...searchCriteria, atsStub } : searchCriteria;

  await initializeWorkflow(ctx, step, workflow, triggerType, platforms);
  try {
    const dailyCheck = await checkDailyLimits(ctx, step, workflow, maxDailyApplications);
    if (dailyCheck.remaining === 0) return await completeAtDailyLimit(ctx, step, workflow);
    const jobsFound = explicitCandidates.length
      ? await loadExplicitCandidates(ctx, step, workflow, explicitCandidates, platforms)
      : await searchWorkflowJobs(ctx, step, workflow, platforms, criteria);

    if (jobsFound.length === 0) {
      return await completeWithoutJobs(
        ctx,
        step,
        workflow,
        notificationService,
        triggerType,
        platforms
      );
    }

    const scoredJobs = await scoreWorkflowJobs(ctx, step, workflow, jobsFound, minMatchScore);
    const screenedJobs = await screenWorkflowJobsWithLlm(ctx, step, workflow, scoredJobs, {
      autoApprove,
      autoApproveThreshold,
      approvalMode,
      limit: dailyCheck.remaining,
    });
    const { approvedJobs, approvalResults } = await processApprovalGates(
      ctx,
      step,
      workflow,
      screenedJobs,
      autoApprove,
      autoApproveThreshold,
      dailyCheck.remaining,
      { approvalMode }
    );

    if (approvalMode === 'slack-immediate') {
      const pendingCount = approvalResults.filter((result) => result.status === 'pending').length;
      completeWorkflow(workflow);
      workflow.steps.push({ step: 'await-slack-approval', status: 'dispatched', pendingCount });
      await step.do(
        'persist-completed-workflow',
        { retries: { limit: 3, delay: '5 seconds' }, timeout: '30 seconds' },
        async () => {
          await ctx.saveWorkflowState(workflow);
          return { saved: true };
        }
      );
      return {
        success: true,
        workflow,
        applications: [],
        pendingApprovalsSent: pendingCount,
        dryRun,
        approvalMode,
      };
    }

    const applicationResults = await submitApprovedApplications(
      ctx,
      step,
      workflow,
      approvedJobs,
      resumeId,
      dryRun,
      { explicitSubmit, submitOptIn }
    );

    completeWorkflow(workflow);
    await runRateLimitedNotificationStep(
      step,
      'send-notification',
      {
        retries: { limit: 2, delay: '10 seconds' },
        timeout: '30 seconds',
      },
      async () => {
        if (!dryRun && workflow.stats.jobsFailed > 0) {
          const findings = workflow.errors
            .filter((entry) => entry && typeof entry === 'object' && 'error' in entry)
            .slice(0, 6)
            .map((entry) => {
              const rec = /** @type {{ step?: unknown; jobId?: unknown; error?: unknown }} */ (
                entry
              );
              return {
                stage: String(rec.step || 'apply-job'),
                category: 'submission-failed',
                observed: `${rec.jobId ? `[${String(rec.jobId)}] ` : ''}${String(rec.error || 'unknown error')}`,
              };
            });
          await notifyDefectBestEffort(ctx.env, {
            scope: 'auto-apply',
            stage: 'apply-job',
            errorType: 'submission-failed',
            severity: 'P1',
            workflowId: workflow.id,
            summary: `ApplicationWorkflow recorded ${workflow.stats.jobsFailed} submission failure(s) (${triggerType})`,
            observed: findings[0]?.observed || `${workflow.stats.jobsFailed} application(s) failed`,
            findings,
            evidence: {
              triggerType,
              jobsFound: workflow.stats.jobsFound,
              jobsApproved: workflow.stats.jobsApproved,
              jobsApplied: workflow.stats.jobsApplied,
              jobsFailed: workflow.stats.jobsFailed,
            },
          });
        }
        return notifyCompletion(notificationService, workflow, triggerType, dryRun, approvedJobs);
      }
    );

    workflow.steps.push({ step: 'notify', status: 'completed' });
    await step.do(
      'persist-completed-workflow',
      { retries: { limit: 3, delay: '5 seconds' }, timeout: '30 seconds' },
      async () => {
        await ctx.saveWorkflowState(workflow);
        return { saved: true };
      }
    );

    return {
      success: workflow.status === 'completed',
      workflow,
      applications: applicationResults,
      dryRun,
    };
  } catch (error) {
    await persistFailedWorkflow(ctx, step, workflow, error);
    throw error;
  }
}

/**
 * Resolves the approval workflow mode from payload or environment without changing legacy callers.
 * Dry runs always use legacy mode to prevent live D1/Slack approval side effects.
 * @param {unknown} requested
 * @param {Record<string, unknown> | undefined} env
 * @param {{ dryRun?: boolean; triggerType?: string }} [context]
 * @returns {'legacy' | 'slack-immediate' | 'auto'}
 */
function resolveApprovalMode(requested, env, context = {}) {
  if (context.dryRun === true) return 'legacy';
  const fromPayload = typeof requested === 'string' ? requested.trim().toLowerCase() : '';
  if (fromPayload === 'slack-immediate' || fromPayload === 'auto' || fromPayload === 'legacy') {
    return fromPayload;
  }
  const triggerType = context.triggerType || '';
  if (triggerType !== 'cron-auto-apply' && triggerType !== 'dashboard-auto-apply') {
    return 'legacy';
  }
  const fromEnv =
    typeof env?.AUTO_APPLY_APPROVAL_MODE === 'string'
      ? env.AUTO_APPLY_APPROVAL_MODE.trim().toLowerCase()
      : '';
  if (fromEnv === 'slack-immediate' || fromEnv === 'auto') return fromEnv;
  return 'legacy';
}

/**
 * Handles a single Slack-approved submission immediately with server-verified D1 approval gating.
 * @param {import('../application.js').ApplicationWorkflow} ctx
 * @param {import('cloudflare:workers').WorkflowStep} step
 * @param {import('./workflow-records.js').WorkflowRecord} workflow
 * @param {import('../../services/notifications.js').NotificationService} notificationService
 * @param {{ approvalId: string; resumeId: string; dryRun: boolean; slackThreadTs?: string; slackChannelId?: string }} params
 * @returns {Promise<Record<string, unknown>>}
 */
async function runSlackApprovedSubmission(ctx, step, workflow, notificationService, params) {
  await initializeWorkflow(ctx, step, workflow, 'slack-approval', []);
  try {
    const verification = await step.do(
      'verify-slack-approval',
      { retries: { limit: 2, delay: '5 seconds' }, timeout: '1 minute' },
      async () => {
        const row = await ctx.env.JOB_DB.prepare(
          'SELECT id, job_id, job_title, company, platform, match_score, status, reviewed_by, notes, approval_metadata FROM approval_requests WHERE id = ?'
        )
          .bind(params.approvalId)
          .first();
        if (!row) {
          return { ok: false, reason: `Approval request not found: ${params.approvalId}` };
        }
        const isReplayClaim = row.status === 'executing' && row.notes === workflow.id;
        if (row.status !== 'approved' && !isReplayClaim) {
          return { ok: false, reason: `Approval request status is ${String(row.status)}` };
        }
        const markSkippedIfOwned = async (/** @type {string} */ reason) => {
          if (row.status !== 'approved' && !isReplayClaim) return;
          const skipStmt = ctx.env.JOB_DB.prepare(
            `UPDATE approval_requests
             SET status = 'skipped', notes = ?, updated_at = datetime('now')
             WHERE id = ? AND (status = 'approved' OR (status = 'executing' AND notes = ?))`
          ).bind(reason.slice(0, 200), params.approvalId, workflow.id);
          if (typeof skipStmt.run === 'function') {
            await skipStmt.run();
          }
        };
        const reviewer =
          typeof row.reviewed_by === 'string' ? row.reviewed_by.trim().toLowerCase() : '';
        if (!['slack', 'api', 'mcp', 'owner', 'admin'].includes(reviewer)) {
          const reason = `Approval request lacks verified human reviewer (${reviewer || 'none'})`;
          await markSkippedIfOwned(reason);
          return { ok: false, reason };
        }
        const platform = normalizeApplicationPlatform(row.platform);
        if (DISABLED_PLATFORMS.includes(platform)) {
          const reason = `Platform is disabled: ${platform}`;
          await markSkippedIfOwned(reason);
          return { ok: false, reason };
        }
        const jobId = String(row.job_id || params.approvalId);
        const existingApplication = await ctx.env.JOB_DB.prepare(
          'SELECT id FROM applications WHERE job_id = ? AND source = ?'
        )
          .bind(jobId, platform)
          .first();
        if (existingApplication) {
          const reason = `Already applied to job: ${platform}:${jobId}`;
          await markSkippedIfOwned(reason);
          return { ok: false, reason };
        }
        const company = String(row.company || '');
        if (company && (await isCompanyAlreadyApplied(ctx.env, company))) {
          const reason = `Already applied to company: ${company}`;
          await markSkippedIfOwned(reason);
          return { ok: false, reason };
        }
        const claimStmt = ctx.env.JOB_DB.prepare(
          `UPDATE approval_requests
           SET status = 'executing', notes = ?, updated_at = datetime('now')
           WHERE id = ? AND (status = 'approved' OR (status = 'executing' AND notes = ?))`
        ).bind(workflow.id, params.approvalId, workflow.id);
        if (typeof claimStmt.run === 'function') {
          const claim = await claimStmt.run();
          if (
            claim &&
            claim.meta &&
            typeof claim.meta.changes === 'number' &&
            claim.meta.changes === 0
          ) {
            return {
              ok: false,
              reason: `Approval request already claimed by another workflow: ${params.approvalId}`,
            };
          }
        }
        let meta = /** @type {Record<string, unknown>} */ ({});
        if (typeof row.approval_metadata === 'string' && row.approval_metadata.trim()) {
          try {
            const parsed = JSON.parse(row.approval_metadata);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              meta = /** @type {Record<string, unknown>} */ (parsed);
            }
          } catch {
            meta = {};
          }
        }
        return {
          ok: true,
          job: {
            id: jobId,
            sourceId: jobId,
            source: platform,
            company,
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
          },
          platform,
        };
      }
    );

    if (!verification.ok || !verification.job) {
      workflow.status = 'completed';
      workflow.completedAt = new Date().toISOString();
      await runRateLimitedNotificationStep(
        step,
        'notify-slack-approval-skipped',
        { retries: { limit: 2, delay: '5 seconds' }, timeout: '30 seconds' },
        async () =>
          deliverSlackThreadMessage(
            notificationService,
            `⚠️ 자동지원 중단: ${escapeSlackMrkdwn(verification.reason || 'verification failed')}`,
            params
          )
      );
      await step.do(
        'persist-completed-workflow',
        { retries: { limit: 3, delay: '5 seconds' }, timeout: '30 seconds' },
        async () => {
          await ctx.saveWorkflowState(workflow);
          return { saved: true };
        }
      );
      return { success: false, workflow, applications: [], reason: verification.reason };
    }

    const platform = String(verification.platform || verification.job.source);
    const hasContainer = Boolean(ctx.env?.ATS_RUNNER);
    const verifiedJob = /** @type {import('./application-submission-gates.js').GateJob} */ (
      attachWorkflowApproval(verification.job, {
        id: params.approvalId,
        status: 'human-approved',
        metadata: {
          humanApproval: { status: 'approved', destination: platform },
          ...(isExternalAtsPlatform(platform)
            ? {
                adapterCapability: {
                  platform,
                  mode: hasContainer ? 'container-ats' : 'manual-review',
                  canSubmit: hasContainer,
                },
              }
            : {}),
        },
      })
    );

    workflow.stats.jobsApproved = 1;
    const applicationResults = await submitApprovedApplications(
      ctx,
      step,
      workflow,
      [verifiedJob],
      params.resumeId,
      params.dryRun,
      { explicitSubmit: true, submitOptIn: true }
    );

    const outcome = /** @type {Record<string, unknown>} */ (applicationResults[0] || {});
    completeWorkflow(workflow);
    // Finalize approval_requests immediately after submission so a later Slack outage or
    // rate-limit failure can never overwrite a completed/handoff outcome back to 'failed'.
    await step.do(
      'finalize-slack-approval',
      { retries: { limit: 3, delay: '5 seconds' }, timeout: '30 seconds' },
      async () => {
        const isHandoff =
          outcome.action === 'handoff_required' ||
          outcome.action === 'browser_rendered_review_required';
        const finalApprovalStatus = isHandoff
          ? 'handoff'
          : outcome.success === true
            ? 'completed'
            : 'failed';
        const updateStmt = ctx.env.JOB_DB.prepare(
          "UPDATE approval_requests SET status = ?, updated_at = datetime('now') WHERE id = ? AND status = 'executing' AND notes = ?"
        ).bind(finalApprovalStatus, params.approvalId, workflow.id);
        if (typeof updateStmt.run === 'function') {
          await updateStmt.run();
        }
        await ctx.saveWorkflowState(workflow);
        if (finalApprovalStatus === 'failed') {
          await notifyDefectBestEffort(ctx.env, {
            scope: 'auto-apply',
            stage: 'slack-approval-submit',
            errorType: 'submission-failed',
            severity: 'P1',
            platform,
            workflowId: workflow.id,
            summary: `Slack-approved submission failed on ${platform}`,
            observed: String(outcome.error || outcome.reason || 'unknown submission error'),
            evidence: {
              approvalId: params.approvalId,
              platform,
              jobId: String(verification.job?.id || ''),
            },
          });
        }
        return { saved: true, finalApprovalStatus };
      }
    );

    await runRateLimitedNotificationStep(
      step,
      'notify-slack-approval-outcome',
      { retries: { limit: 2, delay: '5 seconds' }, timeout: '30 seconds' },
      async () =>
        deliverSlackThreadMessage(
          notificationService,
          formatSlackSubmissionOutcome(verification.job, outcome),
          params
        )
    );

    return {
      success: workflow.status === 'completed',
      workflow,
      applications: applicationResults,
      dryRun: params.dryRun,
    };
  } catch (error) {
    try {
      await step.do(
        'release-failed-slack-approval',
        { retries: { limit: 2, delay: '5 seconds' }, timeout: '30 seconds' },
        async () => {
          let releasedChanges = 0;
          const releaseStmt = ctx.env.JOB_DB.prepare(
            "UPDATE approval_requests SET status = 'failed', updated_at = datetime('now') WHERE id = ? AND status = 'executing' AND notes = ?"
          ).bind(params.approvalId, workflow.id);
          if (typeof releaseStmt.run === 'function') {
            const released = /** @type {{ meta?: { changes?: number } } | undefined} */ (
              await releaseStmt.run()
            );
            releasedChanges = released?.meta?.changes ?? 0;
          }
          // Only notify Slack about an execution failure if the approval was actually still
          // executing (avoids contradicting an already-finalized submission when Slack itself errored).
          if (releasedChanges > 0 && (params.slackChannelId || params.slackThreadTs)) {
            const errText = escapeSlackMrkdwn(
              (error instanceof Error ? error.message : String(error)).slice(0, 240)
            );
            await notificationService
              .sendSlackNotification(
                { text: `❌ *자동지원 실행 중 오류 발생*\n오류: ${errText}` },
                {
                  ...(params.slackChannelId ? { channel: params.slackChannelId } : {}),
                  ...(params.slackThreadTs ? { threadTs: params.slackThreadTs } : {}),
                }
              )
              .catch(() => {});
          }
          return { released: releasedChanges > 0 };
        }
      );
    } catch {
      // Never mask the original workflow failure.
    }
    await persistFailedWorkflow(ctx, step, workflow, error);
    throw error;
  }
}

/**
 * @param {import('../../services/notifications.js').NotificationService} notificationService
 * @param {string} text
 * @param {{ slackChannelId?: string; slackThreadTs?: string }} params
 * @returns {Promise<import('./workflow-notifications.js').WorkflowNotificationOutcome>}
 */
async function deliverSlackThreadMessage(notificationService, text, params) {
  const sent = await notificationService.sendSlackNotification(
    { text },
    {
      ...(params.slackChannelId ? { channel: params.slackChannelId } : {}),
      ...(params.slackThreadTs ? { threadTs: params.slackThreadTs } : {}),
    }
  );
  if (!sent || sent.sent) {
    return { notified: true };
  }
  if (sent.reason === 'not_configured' || sent.reason === 'disabled') {
    return { notified: false, reason: sent.reason };
  }
  if (sent.reason === 'rate_limited' && typeof sent.waitTime === 'number' && sent.waitTime > 0) {
    return { notified: false, reason: 'rate_limited', waitTime: sent.waitTime };
  }
  throw new Error(
    `Slack thread notification failed (${sent.reason || 'unknown'}): ${sent.error || 'unknown error'}`
  );
}

/**
 * @param {Record<string, unknown>} job
 * @param {Record<string, unknown>} outcome
 * @returns {string}
 */
function formatSlackSubmissionOutcome(job, outcome) {
  const title = `${escapeSlackMrkdwn(String(job.company || ''))} / ${escapeSlackMrkdwn(String(job.position || ''))}`;
  const targetUrl = String(outcome.finalUrl || outcome.targetUrl || job.sourceUrl || '').trim();
  const link = targetUrl ? `\n${formatSlackLink(targetUrl, '공고·지원 화면 보기')}` : '';

  if (outcome.action === 'already_applied') {
    return `ℹ️ *이미 지원 완료된 공고입니다*\n${title}${link}`;
  }
  if (
    outcome.action === 'handoff_required' ||
    outcome.action === 'browser_rendered_review_required'
  ) {
    const reason = escapeSlackMrkdwn(String(outcome.reason || '수동 확인 필요'));
    const draft =
      typeof outcome.coverLetter === 'string' && outcome.coverLetter.trim()
        ? `\n\n*Gemini 맞춤 초안:*\n\`\`\`${escapeSlackMrkdwn(outcome.coverLetter.trim().slice(0, 1_500))}\`\`\``
        : '';
    return `⚠️ *수동 확인 필요*\n${title}\n사유: ${reason}${link}${draft}`;
  }
  if (outcome.success === true) {
    return `✅ *자동지원 완료*\n${title}${link}`;
  }
  return `❌ *자동지원 실패*\n${title}\n오류: ${escapeSlackMrkdwn(String(outcome.error || outcome.reason || 'unknown error'))}${link}`;
}

/**
 * @param {import('../application.js').ApplicationWorkflow} ctx
 * @param {import('cloudflare:workers').WorkflowStep} step
 * @param {import('./workflow-records.js').WorkflowRecord} workflow
 * @param {Array<Record<string, unknown> & { source: string }>} candidates
 * @param {string[]} platforms
 * @returns {Promise<Array<Record<string, unknown> & { source: string }>>}
 */
async function loadExplicitCandidates(ctx, step, workflow, candidates, platforms) {
  const platformSet = new Set(platforms);
  const jobsFound = await step.do(
    'load-explicit-candidates',
    {
      retries: { limit: 1, delay: '5 seconds' },
      timeout: '30 seconds',
    },
    async () => candidates.filter((job) => !platformSet.size || platformSet.has(job.source))
  );

  workflow.stats.jobsFound = jobsFound.length;
  workflow.steps.push({
    step: 'load-explicit-candidates',
    status: 'completed',
    count: jobsFound.length,
  });
  await ctx.logWorkflowStep(workflow.id, 'load-explicit-candidates', 'completed', {
    count: jobsFound.length,
    platforms,
  });
  return jobsFound;
}

/**
 * @param {Array<Record<string, unknown> | null | undefined> | unknown} candidates
 * @returns {Array<Record<string, unknown> & { id: string | number; source: string; sourceId: string | number; position: string; sourceUrl: string }>}
 */
function normalizeWorkflowCandidates(candidates) {
  if (!Array.isArray(candidates)) return [];
  return candidates
    .filter((candidate) => candidate && typeof candidate === 'object')
    .map((candidate) => {
      const source = normalizeApplicationPlatform(
        candidate.source || candidate.platform || candidate.loginPlatform
      );
      const id =
        candidate.id || candidate.sourceId || `${source}-${candidate.url || candidate.title}`;
      return {
        ...candidate,
        id,
        sourceId: candidate.sourceId || id,
        source,
        position: candidate.position || candidate.title || '',
        sourceUrl: candidate.sourceUrl || candidate.url || candidate.applyUrl || '',
      };
    });
}
