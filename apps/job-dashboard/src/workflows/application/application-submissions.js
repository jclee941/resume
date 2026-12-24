import {
  attachWorkflowApproval,
  createAtsGateResult,
  createAtsSubmissionPreviews,
  evaluateAtsSubmitGate,
  hasLaterSubmitCandidate,
  safePreviewText,
  WORKFLOW_APPROVAL,
} from './application-submission-gates.js';
import { isExternalAtsPlatform } from './platforms.js';
import { JOBKOREA_2FA_REQUIRED } from '../../handlers/jobkorea/mint-session.js';
import { previewSubmissions } from './submission-previews.js';

export { attachWorkflowApproval, WORKFLOW_APPROVAL };

/**
 * @typedef {{
 *   success?: boolean;
 *   alreadyApplied?: boolean;
 *   status?: string;
 *   error?: string | null;
 *   networkWrite?: boolean;
 *   browserRendered?: boolean;
 *   targetUrl?: string;
 *   finalUrl?: string;
 *   visibleAction?: string;
 *   requiresBrowserAutomation?: boolean;
 *   browserRequired?: boolean;
 *   requiresBrowserRendering?: boolean;
 *   [key: string]: unknown;
 * }} SubmitApplicationResult
 */

/**
 * @typedef {{
 *   logWorkflowStep(workflowId: string, stepName: string, status: string, data?: Record<string, unknown>): Promise<unknown>;
 *   generateCoverLetter(job: unknown): Promise<string>;
 *   getResume(resumeId: string): Promise<unknown>;
 *   submitApplication(params: Record<string, unknown>): Promise<SubmitApplicationResult>;
 *   recordApplication(record: Record<string, unknown>): Promise<unknown>;
 * }} ApplicationSubmissionContext
 */

/**
 * @typedef {import('cloudflare:workers').WorkflowStep} SubmissionStepContext
 */

/**
 * @param {ApplicationSubmissionContext} ctx
 * @param {SubmissionStepContext} step
 * @param {import('./workflow-records.js').WorkflowRecord} workflow
 * @param {import('./application-submission-gates.js').GateJob[]} approvedJobs
 * @param {string} resumeId
 * @param {boolean} dryRun
 * @param {{ explicitSubmit?: boolean; submitOptIn?: boolean }} [submitOptions]
 * @returns {Promise<unknown[]>}
 */
// prettier-ignore
export async function submitApprovedApplications(ctx, step, workflow, approvedJobs, resumeId, dryRun, submitOptions = {}) {
  const applicationResults = [];
  const jobs = Array.isArray(approvedJobs) ? approvedJobs : [];
  const submitOptIn = submitOptions?.explicitSubmit === true || submitOptions?.submitOptIn === true;
  let jobKoreaTwoFactor = false;

  if (!dryRun && jobs.length > 0) {
    for (const job of jobs) {
      const gate = evaluateAtsSubmitGate(job, submitOptIn);
      if (!gate.canSubmit) {
        applicationResults.push(createAtsGateResult(job, gate));
        continue;
      }
      if (jobKoreaTwoFactor && job.source === 'jobkorea') {
        // No further login attempts; skipped jobs count as neither failures nor applications.
        applicationResults.push({
          success: false,
          skipped: true,
          status: 'skipped',
          jobId: job.id,
          reason: JOBKOREA_2FA_REQUIRED,
        });
        continue;
      }

      const { record, ...result } = await step.do(
        `apply-job-${job.id}`,
        {
          retries: {
            limit: isExternalAtsPlatform(job.source) ? 0 : 3,
            delay: '30 seconds',
            backoff: 'exponential',
          },
          timeout: '5 minutes',
        },
        async () => submitApprovedApplication(ctx, workflow, job, resumeId)
      );

      // Rebuild counters from durable results, including when the callback is skipped on replay.
      if (record && record.appliedNow !== false) workflow.stats.jobsApplied++;
      if (!result.success) {
        workflow.stats.jobsFailed++;
        const { code } = result;
        workflow.errors.push({ step: 'apply-job', jobId: job.id, error: result.error, code });
        jobKoreaTwoFactor ||= code === JOBKOREA_2FA_REQUIRED;
      }
      if (record) {
        try {
          await step.do(
            `record-application-${job.id}`,
            { retries: { limit: 3, delay: '5 seconds' }, timeout: '30 seconds' },
            async () => {
              await ctx.recordApplication(record);
              return { recorded: true };
            }
          );
        } catch (error) {
          workflow.errors.push({
            step: 'record-application',
            jobId: job.id,
            error: error instanceof Error ? error.message : String(error),
          });
          throw error;
        }
      }
      applicationResults.push(result);

      if (hasLaterSubmitCandidate(jobs, jobs.indexOf(job), submitOptIn)) {
        await step.sleep('pause-between-applications', '5 seconds');
      }
    }
  } else if (dryRun) {
    applicationResults.push(...createAtsSubmissionPreviews(jobs, resumeId));
    applicationResults.push(...(await previewSubmissions(ctx, step, jobs)));
    // prettier-ignore
    workflow.steps.push({ step: 'apply-jobs', status: 'dry-run', count: jobs.length, previewed: applicationResults.length, networkWrites: 0 });
  }

  /** @type {{ applied: number; failed: number; previewed: number; networkWrites?: number }} */
  const logData = {
    applied: workflow.stats.jobsApplied,
    failed: workflow.stats.jobsFailed,
    previewed: dryRun ? applicationResults.length : 0,
  };
  const stepStatus =
    workflow.stats.jobsFailed > 0
      ? workflow.stats.jobsApplied > 0
        ? 'partial'
        : 'failed'
      : 'completed';
  workflow.steps.push({ step: 'apply-jobs', status: stepStatus, ...logData });
  if (dryRun) logData.networkWrites = 0;
  await ctx.logWorkflowStep(workflow.id, 'apply-jobs', stepStatus, logData);

  return applicationResults;
}

/**
 * @param {ApplicationSubmissionContext} ctx
 * @param {import('./workflow-records.js').WorkflowRecord} workflow
 * @param {import('./application-submission-gates.js').GateJob} job
 * @param {string} resumeId
 * @returns {Promise<{ success: boolean; record?: Record<string, unknown>; [key: string]: unknown }>}
 */
async function submitApprovedApplication(ctx, workflow, job, resumeId) {
  try {
    const coverLetter = await ctx.generateCoverLetter(job);
    const resume = await ctx.getResume(resumeId);

    // prettier-ignore
    const submitResult = await ctx.submitApplication({
      platform: job.source,
      jobId: job.id,
      sourceUrl: job.sourceUrl || job.url,
      resume,
      coverLetter,
      job,
      dryRun: false,
    });

    const record = {
      workflowId: workflow.id,
      jobId: job.id,
      platform: job.source,
      sourceUrl: job.sourceUrl || job.url || null,
      company: job.company,
      position: job.position,
      resumeId,
      coverLetter,
      matchScore: job.matchScore,
    };

    if (submitResult.alreadyApplied || submitResult.status === 'already_applied') {
      return {
        success: true,
        record: { ...record, appliedNow: false },
        networkWrite: false,
        action: 'already_applied',
        status: 'already_applied',
        platform: safePreviewText(job.source),
        jobId: safePreviewText(job.id),
        company: safePreviewText(job.company),
        position: safePreviewText(job.position),
      };
    }

    if (submitResult.success) {
      return { success: true, jobId: job.id, company: job.company, position: job.position, record };
    }

    if (requiresDeferredBrowserAction(submitResult)) {
      return {
        success: true,
        networkWrite: submitResult.networkWrite === true,
        action: submitResult.browserRendered
          ? 'browser_rendered_review_required'
          : 'handoff_required',
        status: submitResult.browserRendered ? 'rendered-review-required' : 'handoff-required',
        platform: safePreviewText(job.source),
        jobId: safePreviewText(job.id),
        company: safePreviewText(job.company),
        position: safePreviewText(job.position),
        reason: safePreviewText(submitResult.error),
        browserRendered: submitResult.browserRendered === true,
        targetUrl: safePreviewText(submitResult.targetUrl),
        finalUrl: safePreviewText(submitResult.finalUrl),
        visibleAction: safePreviewText(submitResult.visibleAction),
        ...(typeof submitResult.coverLetter === 'string' && submitResult.coverLetter
          ? { coverLetter: submitResult.coverLetter }
          : coverLetter
            ? { coverLetter }
            : {}),
        ...(submitResult.captchaDetected
          ? { captchaDetected: true, captchaType: submitResult.captchaType }
          : {}),
        ...(Array.isArray(submitResult.unresolvedRequiredFields)
          ? { unresolvedRequiredFields: submitResult.unresolvedRequiredFields }
          : {}),
        ...(Array.isArray(submitResult.draftAnswers)
          ? { draftAnswers: submitResult.draftAnswers }
          : {}),
      };
    }

    return {
      ...createSubmitFailure(job.id, submitResult.error),
      ...(submitResult.code === JOBKOREA_2FA_REQUIRED ? { code: JOBKOREA_2FA_REQUIRED } : {}),
    };
  } catch (error) {
    return createSubmitFailure(job.id, error instanceof Error ? error.message : String(error));
  }
}

/**
 * @param {SubmitApplicationResult | null | undefined} result
 * @returns {boolean}
 */
function requiresDeferredBrowserAction(result) {
  return Boolean(
    result?.requiresBrowserAutomation === true ||
    result?.browserRequired === true ||
    result?.requiresBrowserRendering === true
  );
}

/**
 * @param {unknown} jobId
 * @param {unknown} error
 * @returns {{ success: boolean; jobId: unknown; error: unknown }}
 */
function createSubmitFailure(jobId, error) {
  return { success: false, jobId, error };
}
