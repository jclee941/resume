import {
  companyKey,
  isCompanyAlreadyApplied,
} from '../../handlers/auto-apply/duplicate-company.js';
import { attachWorkflowApproval } from './application-submissions.js';
import {
  buildApprovalMetadata,
  countSkippedOutcome,
  withHumanApproval,
} from './approval-metadata.js';

export { attachServerAtsCapability } from './approval-metadata.js';

/** Earlier runs whose automated submission of a job failed before the gate stops offering it. */
const MAX_PRIOR_SUBMISSION_FAILURES = 2;
const MAX_RATE_LIMIT_DEFERRALS = 3;

/**
 * @typedef {{
 *   prepare(query: string): {
 *     bind(...values: unknown[]): {
 *       first(): Promise<{ id?: unknown; status?: unknown; failures?: unknown } | null>;
 *       run(): Promise<unknown>;
 *       all?: () => Promise<{
 *         results?: Array<{ workflow_id?: unknown; company?: unknown; job_title?: unknown }>;
 *       }>;
 *     };
 *     all(): Promise<{ results?: Array<{ company?: unknown }> }>;
 *   };
 * }} ApprovalDb
 *
 * @typedef {import('./approval-metadata.js').ApprovalMetadata} ApprovalMetadata
 *
 * @typedef {import('./approval-metadata.js').ScoredJob} ScoredJob
 *
 * @typedef {{
 *   status: string;
 *   job: ScoredJob;
 *   approvalMetadata: ApprovalMetadata;
 *   requestId?: string;
 *   reason?: string;
 * }} ApprovalResult
 *
 * @typedef {{
 *   env: { JOB_DB: ApprovalDb; [key: string]: unknown };
 *   createApprovalRequest(workflowId: string, job: ScoredJob, status: string, matchScore: number, metadata: ApprovalMetadata): Promise<string>;
 *   sendApprovalRequestNotification(
 *     workflowId: string,
 *     requestId: string,
 *     job: ScoredJob,
 *     options?: {
 *       channels?: string[];
 *       deliveredChannels?: Map<string, import('./profile.js').DeliveredChannelReceipt>;
 *     }
 *   ): Promise<import('./profile.js').NotificationDispatchResult | void>;
 *   getApprovalStatus(requestId: string): Promise<string>;
 *   logWorkflowStep(workflowId: string, stepName: string, status: string, details: Record<string, unknown>): Promise<unknown>;
 * }} ApprovalContext
 *
 * @typedef {import('cloudflare:workers').WorkflowStep} ApprovalStep
 *
 * @typedef {{
 *   id: string;
 *   stats: {
 *     jobsApproved: number;
 *     jobsRejected: number;
 *     jobsAlreadyRequested?: number;
 *     jobsAlreadyApplied?: number;
 *     jobsPreviouslyFailed?: number;
 *     [key: string]: unknown;
 *   };
 *   steps: unknown[];
 *   [key: string]: unknown;
 * }} ApprovalWorkflow
 */

/**
 * @param {ApprovalContext} ctx
 * @param {ApprovalStep} step
 * @param {ApprovalWorkflow} workflow
 * @param {ScoredJob[]} scoredJobs
 * @param {boolean} autoApprove
 * @param {number} autoApproveThreshold
 * @param {number} [limit] the most jobs to approve or ask about (the daily applications left);
 *   jobs already applied to are skipped without counting, so they never use it up
 * @param {{ approvalMode?: 'legacy' | 'slack-immediate' | 'auto' }} [options]
 * @returns {Promise<{ approvedJobs: Array<import('./workflow-notifications.js').ApprovedJob>; approvalResults: ApprovalResult[] }>}
 */
export async function processApprovalGates(
  ctx,
  step,
  workflow,
  scoredJobs,
  autoApprove,
  autoApproveThreshold,
  limit = Number.POSITIVE_INFINITY,
  options = {}
) {
  const slackImmediate = options.approvalMode === 'slack-immediate';
  const approvedJobs = [];
  const evaluatedResults = [];
  const approvedCompanies = new Set();
  let granted = 0;

  for (const job of scoredJobs) {
    if (granted >= limit) break;
    const approvalMetadata = buildApprovalMetadata(job);
    if (slackImmediate) {
      approvalMetadata.approvalMode = 'slack-immediate';
    }
    const company = companyKey(job.company);
    if (company && approvedCompanies.has(company)) {
      evaluatedResults.push({
        status: 'already-applied',
        job,
        reason: 'Company approved earlier in this run',
        approvalMetadata,
      });
      continue;
    }
    const approvalResult = await step.do(
      `approval-gate-${job.id}`,
      { retries: { limit: 2, delay: '5 seconds' }, timeout: '2 minutes' },
      async () =>
        evaluateApproval(
          ctx,
          workflow,
          job,
          slackImmediate ? false : autoApprove,
          autoApproveThreshold,
          approvalMetadata,
          { slackImmediate }
        )
    );

    const { requestId } = approvalResult;
    if (approvalResult.status === 'pending' && requestId) {
      // Separate step so a retried gate never re-sends the notification.
      /** @type {Map<string, import('./profile.js').DeliveredChannelReceipt>} */
      const deliveredChannels = new Map();
      let notifyOutcome = await step.do(
        `approval-notify-${job.id}`,
        { retries: { limit: 2, delay: '5 seconds' }, timeout: '1 minute' },
        async () =>
          ctx.sendApprovalRequestNotification(workflow.id, requestId, job, { deliveredChannels })
      );
      let retryChannels = notifyOutcome?.retryChannels;
      for (let deferral = 1; deferral <= MAX_RATE_LIMIT_DEFERRALS; deferral++) {
        if (
          !notifyOutcome ||
          notifyOutcome.sent !== false ||
          notifyOutcome.reason !== 'rate_limited' ||
          typeof notifyOutcome.waitTime !== 'number' ||
          notifyOutcome.waitTime <= 0
        ) {
          break;
        }
        const delaySeconds = Math.max(1, Math.ceil(notifyOutcome.waitTime / 1000));
        const waitStepName =
          deferral === 1
            ? `approval-notify-wait-${job.id}`
            : `approval-notify-wait-${job.id}-${deferral}`;
        const retryStepName =
          deferral === 1
            ? `approval-notify-retry-${job.id}`
            : `approval-notify-retry-${job.id}-${deferral}`;
        await step.sleep(waitStepName, `${delaySeconds} seconds`);
        notifyOutcome = await step.do(
          retryStepName,
          {
            retries: { limit: 2, delay: '5 seconds', backoff: 'exponential' },
            timeout: '1 minute',
          },
          async () =>
            ctx.sendApprovalRequestNotification(workflow.id, requestId, job, {
              ...(retryChannels ? { channels: retryChannels } : {}),
              deliveredChannels,
            })
        );
        if (notifyOutcome?.retryChannels) {
          retryChannels = notifyOutcome.retryChannels;
        }
      }
      if (
        notifyOutcome &&
        notifyOutcome.sent === false &&
        notifyOutcome.reason !== 'disabled' &&
        notifyOutcome.reason !== 'not_configured'
      ) {
        throw new Error(
          `Approval notification retry failed (${notifyOutcome.reason || 'unknown'})`
        );
      }
    }

    if (
      company &&
      (isApprovedResult(approvalResult.status) ||
        (slackImmediate && approvalResult.status === 'pending'))
    ) {
      approvedCompanies.add(company);
    }
    if (isApprovedResult(approvalResult.status) || approvalResult.status === 'pending') granted++;
    evaluatedResults.push(approvalResult);
  }

  const approvalResults = slackImmediate
    ? evaluatedResults
    : await resolvePendingApprovals(ctx, step, evaluatedResults);

  for (const approvalResult of approvalResults) {
    if (isApprovedResult(approvalResult.status)) {
      approvedJobs.push(createApprovedJob(approvalResult));
      workflow.stats.jobsApproved++;
    } else {
      countSkippedOutcome(workflow.stats, approvalResult.status);
    }
  }

  const summary = {
    approved: workflow.stats.jobsApproved,
    rejected: workflow.stats.jobsRejected,
    alreadyRequested: workflow.stats.jobsAlreadyRequested ?? 0,
    alreadyApplied: workflow.stats.jobsAlreadyApplied ?? 0,
    previouslyFailed: workflow.stats.jobsPreviouslyFailed ?? 0,
    approvalMetadata: approvalResults.map((result) => {
      // Full posting descriptions stay on approval_requests.approval_metadata; omit them from
      // workflow state and workflow_logs summaries to keep D1/Workflow step payloads compact.
      const { description: _description, ...compactMeta } = result.approvalMetadata;
      return {
        ...compactMeta,
        status: result.status,
      };
    }),
  };
  workflow.steps.push({ step: 'approval-gate', status: 'completed', ...summary });
  await ctx.logWorkflowStep(workflow.id, 'approval-gate', 'completed', summary);

  return { approvedJobs, approvalResults };
}

/**
 * Waits once for every pending approval, then reads their decisions in one step.
 * @param {ApprovalContext} ctx
 * @param {ApprovalStep} step
 * @param {ApprovalResult[]} results
 * @returns {Promise<ApprovalResult[]>}
 */
async function resolvePendingApprovals(ctx, step, results) {
  const pending = results.filter((result) => result.status === 'pending');
  if (pending.length === 0) return results;

  await step.sleep('wait-approvals', '24 hours');
  const decisions = await step.do(
    'resolve-approvals',
    { retries: { limit: 2, delay: '5 seconds' }, timeout: '2 minutes' },
    async () => {
      /** @type {Array<{ status: string; approvalMetadata: ApprovalMetadata }>} */
      const resolved = [];
      for (const result of pending) {
        const requestId = /** @type {string} */ (result.requestId);
        const status = await ctx.getApprovalStatus(requestId);
        resolved.push({
          status: status === 'approved' ? 'human-approved' : status,
          approvalMetadata:
            status === 'approved'
              ? withHumanApproval(result.approvalMetadata, result.job)
              : result.approvalMetadata,
        });
      }
      return resolved;
    }
  );

  return results.map((result) =>
    result.status === 'pending' ? { ...result, ...decisions.shift() } : result
  );
}

/**
 * @param {ApprovalContext} ctx
 * @param {ApprovalWorkflow} workflow
 * @param {ScoredJob} job
 * @param {boolean} autoApprove
 * @param {number} autoApproveThreshold
 * @param {ApprovalMetadata} approvalMetadata
 * @param {{ slackImmediate?: boolean }} [options]
 * @returns {Promise<ApprovalResult>}
 */
async function evaluateApproval(
  ctx,
  workflow,
  job,
  autoApprove,
  autoApproveThreshold,
  approvalMetadata,
  options = {}
) {
  const db = ctx.env.JOB_DB;
  const existing = await db
    .prepare('SELECT id FROM applications WHERE job_id = ? AND source = ?')
    .bind(job.id, job.source)
    .first();

  if (existing) {
    return { status: 'already-applied', job, approvalMetadata };
  }

  if (await isCompanyAlreadyApplied(ctx.env, job.company)) {
    return { status: 'already-applied', job, reason: 'Company already applied', approvalMetadata };
  }

  if ((await countPriorSubmissionFailures(db, workflow.id, job)) >= MAX_PRIOR_SUBMISSION_FAILURES) {
    return {
      status: 'previously-failed',
      job,
      reason: 'Automated submission failed in earlier runs',
      approvalMetadata,
    };
  }

  // An earlier request for this job (any workflow) means the owner was already asked. A
  // rejection always sticks; an undecided or approved-but-unsent one only stops runs that need
  // a human, because auto-approval decides for the owner. The gate's own id is excluded so a
  // retried step that already inserted its request is not mistaken for an earlier one.
  const ownRequestId = `approval-${workflow.id}-${job.id}`;
  const autoApproves = autoApprove && job.matchScore >= autoApproveThreshold;
  const earlier = await db
    .prepare(
      "SELECT id, status FROM approval_requests WHERE job_id = ? AND id != ? ORDER BY status = 'rejected' DESC LIMIT 1"
    )
    .bind(job.id, ownRequestId)
    .first();

  if (earlier && (earlier.status === 'rejected' || !autoApproves)) {
    return {
      status: 'already-requested',
      job,
      requestId: String(earlier.id),
      approvalMetadata,
    };
  }

  if (autoApproves) {
    const requestId = await ctx.createApprovalRequest(
      workflow.id,
      job,
      'auto-approved',
      job.matchScore,
      approvalMetadata
    );
    if (earlier) await supersedePendingRequests(db, job.id, requestId);
    return { status: 'auto-approved', job, requestId, approvalMetadata };
  }

  if (options.slackImmediate) {
    const requestId = await ctx.createApprovalRequest(
      workflow.id,
      job,
      'pending',
      job.matchScore,
      approvalMetadata
    );
    return { status: 'pending', job, requestId, approvalMetadata };
  }

  if (job.matchScore >= 75) {
    const requestId = await ctx.createApprovalRequest(
      workflow.id,
      job,
      'approved',
      job.matchScore,
      approvalMetadata
    );
    return { status: 'approved', job, requestId, approvalMetadata };
  }

  if (job.matchScore >= 60) {
    const requestId = await ctx.createApprovalRequest(
      workflow.id,
      job,
      'pending',
      job.matchScore,
      approvalMetadata
    );
    return { status: 'pending', job, requestId, approvalMetadata };
  }

  await ctx.createApprovalRequest(workflow.id, job, 'rejected', job.matchScore, approvalMetadata);
  return { status: 'rejected', job, reason: 'Match score below threshold', approvalMetadata };
}

/**
 * Counts the other runs whose apply-job step recorded a failure for the job (either the same
 * job id or a reposted job from the same platform, normalized company, and position).
 * @param {ApprovalDb} db
 * @param {string} workflowId
 * @param {ScoredJob} job
 * @returns {Promise<number>}
 */
async function countPriorSubmissionFailures(db, workflowId, job) {
  const row = await db
    .prepare(
      `SELECT COUNT(DISTINCT w.id) AS failures
       FROM application_workflows w, json_each(w.data, '$.errors') e
       WHERE w.id != ?
         AND json_extract(e.value, '$.step') = 'apply-job'
         AND json_extract(e.value, '$.jobId') = ?`
    )
    .bind(workflowId, job.id)
    .first();
  const byId = Number(row?.failures ?? 0);
  if (byId >= MAX_PRIOR_SUBMISSION_FAILURES) return byId;

  const targetCompany = companyKey(job.company);
  const targetPosition = normalizePosition(job.position ?? job.title);
  const platform = typeof job.source === 'string' ? job.source : '';
  if (!targetCompany || !targetPosition || !platform) return byId;

  const bound = db
    .prepare(
      `SELECT DISTINCT w.id AS workflow_id, r.company, r.job_title
       FROM application_workflows w, json_each(w.data, '$.errors') e
       JOIN approval_requests r
         ON r.workflow_id = w.id
        AND r.job_id = json_extract(e.value, '$.jobId')
       WHERE w.id != ?
         AND json_extract(e.value, '$.step') = 'apply-job'
         AND r.platform = ?`
    )
    .bind(workflowId, platform);
  if (typeof bound.all !== 'function') return byId;

  const { results = [] } = await bound.all();
  const failedRuns = new Set();
  for (const failedRow of results) {
    if (
      failedRow.workflow_id != null &&
      companyKey(failedRow.company) === targetCompany &&
      normalizePosition(failedRow.job_title) === targetPosition
    ) {
      failedRuns.add(String(failedRow.workflow_id));
    }
  }
  return Math.max(byId, failedRuns.size);
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizePosition(value) {
  return typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, ' ') : '';
}

/**
 * Closes requests an earlier run left waiting on the owner once auto-approval decided the job.
 * @param {ApprovalDb} db
 * @param {unknown} jobId
 * @param {string} requestId
 * @returns {Promise<void>}
 */
async function supersedePendingRequests(db, jobId, requestId) {
  await db
    .prepare(
      `UPDATE approval_requests
       SET status = 'superseded', reviewed_by = 'auto-apply', reviewed_at = datetime('now'),
           updated_at = datetime('now')
       WHERE job_id = ? AND status = 'pending' AND id != ?`
    )
    .bind(jobId, requestId)
    .run();
}

/**
 * @param {string} status
 * @returns {boolean}
 */
function isApprovedResult(status) {
  return status === 'approved' || status === 'auto-approved' || status === 'human-approved';
}

/**
 * @param {ApprovalResult} result
 * @returns {import('./workflow-notifications.js').ApprovedJob}
 */
function createApprovedJob(result) {
  return /** @type {import('./workflow-notifications.js').ApprovedJob} */ (
    attachWorkflowApproval(result.job, {
      id: result.requestId,
      status: result.status,
      metadata:
        /** @type {import('./application-submission-gates.js').WorkflowApproval['metadata']} */ (
          result.approvalMetadata
        ),
    })
  );
}
