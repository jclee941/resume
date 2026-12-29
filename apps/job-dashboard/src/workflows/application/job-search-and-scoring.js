import { companyKey, loadAppliedCompanyKeys } from '../../handlers/auto-apply/duplicate-company.js';
import { calculateMatchScore, isJobEligible } from '../../handlers/auto-apply/match-scoring.js';
import { isLiteLlmConfigured } from '../../services/llm/litellm-client.js';
import { screenJobsBatch } from '../../services/llm/job-screener.js';
import { isAtsDryRunPlatform } from './platforms.js';
import { averageScore } from './workflow-records.js';

const DEFAULT_LLM_SCREEN_BUDGET_MS = 120_000;

/**
 * @typedef {{
 *   saveWorkflowState(workflow: import('./workflow-records.js').WorkflowRecord): Promise<unknown>;
 *   logWorkflowStep(workflowId: string, stepName: string, status: string, data?: Record<string, unknown>): Promise<unknown>;
 *   getDailyApplicationCount(date: string): Promise<number>;
 *   searchJobs(platform: string, searchCriteria?: Record<string, unknown>): Promise<Array<Record<string, unknown>>>;
 *   getMatchingConfig(): Promise<import('../../handlers/auto-apply/match-scoring.js').MatchScoringConfig>;
 * }} ApplicationWorkflowContext
 */

/**
 * @typedef {import('cloudflare:workers').WorkflowStep} WorkflowStepContext
 */

/**
 * @typedef {{
 *   remaining: number;
 *   alreadyApplied: number;
 * }} DailyLimitCheckResult
 */

/**
 * @typedef {import('../../handlers/auto-apply/match-scoring.js').ScorableJob & Record<string, unknown> & {
 *   source?: string;
 *   matchScore?: number;
 *   matchPercentage?: number | string;
 *   atsStub?: boolean;
 * }} JobSearchRecord
 */

/**
 * @typedef {JobSearchRecord & {
 *   matchScore: number;
 * }} ScoredWorkflowJob
 */

/**
 * @param {ApplicationWorkflowContext} ctx
 * @param {WorkflowStepContext} step
 * @param {import('./workflow-records.js').WorkflowRecord} workflow
 * @param {string} triggerType
 * @param {string[]} platforms
 * @returns {Promise<void>}
 */
export async function initializeWorkflow(ctx, step, workflow, triggerType, platforms) {
  await step.do(
    'initialize-workflow',
    {
      retries: { limit: 3, delay: '5 seconds' },
      timeout: '30 seconds',
    },
    async () => {
      await ctx.saveWorkflowState(workflow);
      await ctx.logWorkflowStep(workflow.id, 'initialize', 'completed', { triggerType, platforms });
      return { initialized: true };
    }
  );

  workflow.steps.push({ step: 'initialize', status: 'completed' });
}

/**
 * @param {ApplicationWorkflowContext} ctx
 * @param {WorkflowStepContext} step
 * @param {import('./workflow-records.js').WorkflowRecord} workflow
 * @param {number} maxDailyApplications
 * @returns {Promise<DailyLimitCheckResult>}
 */
export async function checkDailyLimits(ctx, step, workflow, maxDailyApplications) {
  const dailyCheck = await step.do(
    'check-daily-limits',
    {
      retries: { limit: 2, delay: '5 seconds' },
      timeout: '30 seconds',
    },
    async () => {
      const today = new Date().toISOString().split('T')[0];
      const count = await ctx.getDailyApplicationCount(today);
      const remaining = Math.max(0, maxDailyApplications - count);

      return { remaining, alreadyApplied: count };
    }
  );

  workflow.steps.push({
    step: 'check-daily-limits',
    status: 'completed',
    remaining: dailyCheck.remaining,
  });

  return dailyCheck;
}

/**
 * @param {ApplicationWorkflowContext} ctx
 * @param {WorkflowStepContext} step
 * @param {import('./workflow-records.js').WorkflowRecord} workflow
 * @param {string[]} platforms
 * @param {Record<string, unknown>} [searchCriteria]
 * @returns {Promise<JobSearchRecord[]>}
 */
export async function searchWorkflowJobs(ctx, step, workflow, platforms, searchCriteria) {
  /** @type {JobSearchRecord[]} */
  const jobsFound = [];
  let failedPlatforms = 0;

  for (const platform of platforms) {
    const outcome = await step
      .do(
        `search-jobs-${platform}`,
        {
          retries: { limit: 2, delay: '10 seconds', backoff: 'exponential' },
          timeout: '5 minutes',
        },
        async () => {
          const platformJobs = await ctx.searchJobs(platform, searchCriteria);
          return {
            jobs: withinStepResultLimit(
              platform,
              platformJobs.map((job) => ({ ...job, source: platform }))
            ),
            error: null,
          };
        }
      )
      .catch((error) => ({
        jobs: [],
        error: error instanceof Error ? error.message : String(error),
      }));

    if (outcome.error !== null) {
      failedPlatforms++;
      workflow.errors.push({ platform, error: outcome.error });
      console.error(`Failed to search ${platform}:`, outcome.error);
    }
    jobsFound.push(...outcome.jobs);

    if (platforms.indexOf(platform) < platforms.length - 1) {
      await step.sleep(`pause-after-${platform}`, '10 seconds');
    }
  }

  workflow.stats.jobsFound = jobsFound.length;
  workflow.searchFailed = platforms.length > 0 && failedPlatforms === platforms.length;
  const status = workflow.searchFailed ? 'failed' : 'completed';
  workflow.steps.push({ step: 'search-jobs', status, count: jobsFound.length, failedPlatforms });
  await ctx.logWorkflowStep(workflow.id, 'search-jobs', status, {
    count: jobsFound.length,
    failedPlatforms,
  });

  return jobsFound;
}

/**
 * Scores every found job and keeps those at or above the threshold, best first. The daily cap is
 * applied by the approval gate, so jobs already applied to do not use it up.
 * @param {ApplicationWorkflowContext} ctx
 * @param {WorkflowStepContext} step
 * @param {import('./workflow-records.js').WorkflowRecord} workflow
 * @param {JobSearchRecord[]} jobsFound
 * @param {number} minMatchScore
 * @returns {Promise<ScoredWorkflowJob[]>}
 */
export async function scoreWorkflowJobs(ctx, step, workflow, jobsFound, minMatchScore) {
  const scoredJobs = await step.do(
    'score-jobs',
    {
      retries: { limit: 2, delay: '5 seconds' },
      timeout: '2 minutes',
    },
    async () => {
      const config = await ctx.getMatchingConfig();

      return jobsFound
        .filter((job) => isJobEligible(job, config))
        .map((job) => scoreJob(job, config))
        .filter((job) => job.matchScore >= minMatchScore)
        .sort((a, b) => b.matchScore - a.matchScore);
    }
  );

  workflow.stats.jobsScored = scoredJobs.length;
  workflow.steps.push({ step: 'score-jobs', status: 'completed', count: scoredJobs.length });
  await ctx.logWorkflowStep(workflow.id, 'score-jobs', 'completed', {
    count: scoredJobs.length,
    averageScore: averageScore(scoredJobs),
  });

  return scoredJobs;
}

/**
 * Loads already-applied jobs, companies, and prior approval requests in bulk so LLM screening
 * spends its budget exclusively on fresh candidates instead of already-seen postings.
 * @param {Record<string, unknown> | undefined} env
 * @param {string} workflowId
 * @returns {Promise<{
 *   appliedJobKeys: Set<string>;
 *   appliedCompanyKeys: Set<string>;
 *   rejectedJobIds: Set<string>;
 *   requestedJobIds: Set<string>;
 * }>}
 */
async function loadScreeningExclusions(env, workflowId) {
  /** @type {Set<string>} */
  const appliedJobKeys = new Set();
  /** @type {Set<string>} */
  const rejectedJobIds = new Set();
  /** @type {Set<string>} */
  const requestedJobIds = new Set();
  const appliedCompanyKeys = await loadAppliedCompanyKeys(
    /** @type {Parameters<typeof loadAppliedCompanyKeys>[0]} */ (env)
  ).catch(() => new Set());

  const db =
    /** @type {{ prepare?: (sql: string) => { all?: () => Promise<{ results?: Array<Record<string, unknown>> }>; bind?: (...args: unknown[]) => { all?: () => Promise<{ results?: Array<Record<string, unknown>> }> } } } | undefined} */ (
      env?.JOB_DB
    );
  if (!db || typeof db.prepare !== 'function') {
    return { appliedJobKeys, appliedCompanyKeys, rejectedJobIds, requestedJobIds };
  }

  try {
    const appStmt = db.prepare('SELECT source, job_id FROM applications WHERE job_id IS NOT NULL');
    if (typeof appStmt?.all === 'function') {
      const { results = [] } = await appStmt.all();
      for (const row of results) {
        if (row?.source && row?.job_id != null) {
          appliedJobKeys.add(`${String(row.source)}:${String(row.job_id)}`);
        }
      }
    }
  } catch {
    // Non-fatal: approval-gate enforces exact D1 checks per job.
  }

  try {
    const reqStmt = db
      .prepare('SELECT job_id, status FROM approval_requests WHERE workflow_id != ?')
      .bind?.(workflowId);
    if (typeof reqStmt?.all === 'function') {
      const { results = [] } = await reqStmt.all();
      for (const row of results) {
        if (row?.job_id == null) continue;
        const jobId = String(row.job_id);
        requestedJobIds.add(jobId);
        if (row.status === 'rejected') {
          rejectedJobIds.add(jobId);
        }
      }
    }
  } catch {
    // Non-fatal: approval-gate enforces exact D1 checks per job.
  }

  return { appliedJobKeys, appliedCompanyKeys, rejectedJobIds, requestedJobIds };
}

/**
 * Runs LiteLLM Gemini Flash screening in a durable step when configured.
 * Pre-filters already-applied jobs/companies and already-requested postings before slicing
 * `maxJobs` so screening budget is spent exclusively on fresh, unique-company candidates.
 * Drops postings recommended as `skip`, and keeps screened candidates ranked ahead of fallbacks.
 * @param {ApplicationWorkflowContext & { env?: Record<string, unknown> }} ctx
 * @param {WorkflowStepContext} step
 * @param {import('./workflow-records.js').WorkflowRecord} workflow
 * @param {ScoredWorkflowJob[]} scoredJobs
 * @param {{
 *   maxJobs?: number;
 *   budgetMs?: number;
 *   autoApprove?: boolean;
 *   autoApproveThreshold?: number;
 *   approvalMode?: 'legacy' | 'slack-immediate' | 'auto';
 *   limit?: number;
 * }} [options]
 * @returns {Promise<ScoredWorkflowJob[]>}
 */
export async function screenWorkflowJobsWithLlm(ctx, step, workflow, scoredJobs, options = {}) {
  if (scoredJobs.length === 0 || !isLiteLlmConfigured(ctx.env)) {
    return scoredJobs;
  }

  const slackImmediate = options.approvalMode === 'slack-immediate';
  const effectiveAutoApprove = slackImmediate ? false : options.autoApprove === true;
  const autoApproveThreshold = Number(options.autoApproveThreshold ?? 75);
  const derivedMaxJobs =
    typeof options.limit === 'number' && Number.isFinite(options.limit) && options.limit > 0
      ? Math.min(20, Math.max(15, options.limit * 2))
      : 15;
  const maxJobs = options.maxJobs ?? derivedMaxJobs;

  const screened = await step.do(
    'llm-screen-jobs',
    {
      retries: { limit: 1, delay: '10 seconds' },
      timeout: '3 minutes',
    },
    async () => {
      const exclusions = await loadScreeningExclusions(ctx.env, workflow.id);
      /** @type {ScoredWorkflowJob[]} */
      const freshPrimary = [];
      /** @type {ScoredWorkflowJob[]} */
      const freshDuplicateCompany = [];
      /** @type {Set<string>} */
      const seenFreshCompanies = new Set();
      let preFilteredCount = 0;

      for (const job of scoredJobs) {
        const jobId = job.id != null ? String(job.id) : '';
        const source = typeof job.source === 'string' ? job.source : '';
        if (source && jobId && exclusions.appliedJobKeys.has(`${source}:${jobId}`)) {
          preFilteredCount += 1;
          continue;
        }
        const cKey = companyKey(job.company);
        if (cKey && exclusions.appliedCompanyKeys.has(cKey)) {
          preFilteredCount += 1;
          continue;
        }
        const autoApproves = effectiveAutoApprove && job.matchScore >= autoApproveThreshold;
        if (
          jobId &&
          (exclusions.rejectedJobIds.has(jobId) ||
            (!autoApproves && exclusions.requestedJobIds.has(jobId)))
        ) {
          preFilteredCount += 1;
          continue;
        }
        if (cKey && seenFreshCompanies.has(cKey)) {
          freshDuplicateCompany.push(job);
          continue;
        }
        if (cKey) seenFreshCompanies.add(cKey);
        freshPrimary.push(job);
      }

      if (freshPrimary.length === 0) {
        return {
          screenedCount: 0,
          failedCount: 0,
          droppedCount: 0,
          preFilteredCount,
          kept: /** @type {ScoredWorkflowJob[]} */ ([]),
        };
      }

      const outcome = await screenJobsBatch(ctx.env || {}, freshPrimary, {
        maxJobs,
        budgetMs: options.budgetMs ?? DEFAULT_LLM_SCREEN_BUDGET_MS,
      });
      const sampleError =
        outcome.failedCount > 0
          ? outcome.jobs
              .find((job) => typeof job.llmScreeningError === 'string' && job.llmScreeningError)
              ?.llmScreeningError?.slice(0, 200)
          : undefined;

      const screenedKept = outcome.jobs
        .filter((job) => job.llmScreening?.screened && job.llmScreening.recommendation !== 'skip')
        .sort((a, b) => {
          const fitDiff = Number(b.llmFitScore ?? 0) - Number(a.llmFitScore ?? 0);
          return fitDiff !== 0 ? fitDiff : Number(b.matchScore ?? 0) - Number(a.matchScore ?? 0);
        });
      const failedOrDeferredTargets = outcome.jobs
        .slice(0, maxJobs)
        .filter((job) => !job.llmScreening?.screened)
        .sort((a, b) => Number(b.matchScore ?? 0) - Number(a.matchScore ?? 0));
      const unscreenedTail = [...outcome.jobs.slice(maxJobs), ...freshDuplicateCompany].sort(
        (a, b) => Number(b.matchScore ?? 0) - Number(a.matchScore ?? 0)
      );

      // In slack-immediate mode, when Gemini screened at least one candidate, avoid dumping
      // unscreened tail postings behind Gemini-vetted approvals.
      const kept =
        slackImmediate && outcome.screenedCount > 0
          ? [...screenedKept, ...failedOrDeferredTargets]
          : [...screenedKept, ...failedOrDeferredTargets, ...unscreenedTail];
      const droppedCount = outcome.jobs.filter(
        (job) => job.llmScreening?.recommendation === 'skip'
      ).length;

      return {
        screenedCount: outcome.screenedCount,
        failedCount: outcome.failedCount,
        droppedCount,
        preFilteredCount,
        ...(sampleError ? { sampleError } : {}),
        kept: /** @type {ScoredWorkflowJob[]} */ (kept),
      };
    }
  );

  const stepSummary = {
    screenedCount: screened.screenedCount,
    failedCount: screened.failedCount,
    droppedCount: screened.droppedCount,
    ...(screened.preFilteredCount ? { preFilteredCount: screened.preFilteredCount } : {}),
    ...(screened.sampleError ? { sampleError: screened.sampleError } : {}),
  };
  workflow.steps.push({
    step: 'llm-screen-jobs',
    status: 'completed',
    ...stepSummary,
  });
  await ctx.logWorkflowStep(workflow.id, 'llm-screen-jobs', 'completed', stepSummary);

  return screened.kept;
}

/**
 * @param {JobSearchRecord} job
 * @param {import('../../handlers/auto-apply/match-scoring.js').MatchScoringConfig} config
 * @returns {ScoredWorkflowJob}
 */
function scoreJob(job, config) {
  const explicitScore = normalizedExplicitScore(job);
  const matchScore =
    explicitScore !== null
      ? explicitScore
      : hasDeterministicAtsDryRunScore(job)
        ? /** @type {number} */ (job.matchScore)
        : calculateMatchScore(job, config);
  const scoredJob = { ...job, matchScore };

  if (!isAtsDryRunJob(scoredJob)) return scoredJob;

  return {
    ...scoredJob,
    dryRun: true,
    status: 'dry-run',
    action: 'would_apply',
  };
}

/**
 * @param {JobSearchRecord} [job]
 * @returns {number | null}
 */
function normalizedExplicitScore(job) {
  return normalizeScore(job?.matchPercentage) ?? normalizeScore(job?.matchScore);
}

/**
 * @param {unknown} [value]
 * @returns {number | null}
 */
function normalizeScore(value) {
  if (value === null || value === undefined || value === '') return null;
  const score = Number(value);
  return Number.isFinite(score) && score >= 0 && score <= 100 ? score : null;
}

/**
 * @param {JobSearchRecord} job
 * @returns {boolean}
 */
function hasDeterministicAtsDryRunScore(job) {
  return isAtsDryRunJob(job) && Number.isFinite(job.matchScore);
}

/**
 * @param {JobSearchRecord} [job]
 * @returns {boolean}
 */
function isAtsDryRunJob(job) {
  return job?.atsStub === true && isAtsDryRunPlatform(job.source);
}

/** Workflows keeps a step result of at most 1 MiB; this leaves room for the rest of it. */
const SEARCH_STEP_RESULT_BYTES = 900_000;

/**
 * The leading jobs (search order) whose JSON fits in one Workflows step result.
 * @param {string} platform
 * @param {JobSearchRecord[]} jobs
 * @returns {JobSearchRecord[]}
 */
function withinStepResultLimit(platform, jobs) {
  const encoder = new TextEncoder();
  let bytes = 0;
  const kept = [];
  for (const job of jobs) {
    bytes += encoder.encode(JSON.stringify(job)).length + 1;
    if (bytes > SEARCH_STEP_RESULT_BYTES) break;
    kept.push(job);
  }
  if (kept.length < jobs.length) {
    console.warn(
      `[search-jobs] ${platform}: kept ${kept.length} of ${jobs.length} jobs to fit the step result`
    );
  }
  return kept;
}
