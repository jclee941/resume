import { calculateMatchScore, isJobEligible } from '../../handlers/auto-apply/match-scoring.js';
import { isLiteLlmConfigured } from '../../services/llm/litellm-client.js';
import { screenJobsBatch } from '../../services/llm/job-screener.js';
import { isAtsDryRunPlatform } from './platforms.js';
import { averageScore } from './workflow-records.js';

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
 * Runs LiteLLM Gemini Flash screening in a durable step when configured.
 * Drops postings recommended as `skip`, keeps the rest sorted by Gemini fitScore.
 * @param {ApplicationWorkflowContext & { env?: Record<string, unknown> }} ctx
 * @param {WorkflowStepContext} step
 * @param {import('./workflow-records.js').WorkflowRecord} workflow
 * @param {ScoredWorkflowJob[]} scoredJobs
 * @param {{ maxJobs?: number }} [options]
 * @returns {Promise<ScoredWorkflowJob[]>}
 */
export async function screenWorkflowJobsWithLlm(ctx, step, workflow, scoredJobs, options = {}) {
  if (scoredJobs.length === 0 || !isLiteLlmConfigured(ctx.env)) {
    return scoredJobs;
  }

  const screened = await step.do(
    'llm-screen-jobs',
    {
      retries: { limit: 1, delay: '10 seconds' },
      timeout: '3 minutes',
    },
    async () => {
      const outcome = await screenJobsBatch(ctx.env || {}, scoredJobs, {
        maxJobs: options.maxJobs ?? 15,
      });
      const sampleError =
        outcome.failedCount > 0
          ? outcome.jobs
              .find((job) => typeof job.llmScreeningError === 'string' && job.llmScreeningError)
              ?.llmScreeningError?.slice(0, 200)
          : undefined;
      const kept = outcome.jobs
        .filter((job) => job.llmScreening?.recommendation !== 'skip')
        .sort((a, b) => {
          const scoreA =
            typeof a.llmFitScore === 'number' ? a.llmFitScore : Number(a.matchScore ?? 0);
          const scoreB =
            typeof b.llmFitScore === 'number' ? b.llmFitScore : Number(b.matchScore ?? 0);
          return scoreB - scoreA;
        });
      return {
        screenedCount: outcome.screenedCount,
        failedCount: outcome.failedCount,
        droppedCount: outcome.jobs.length - kept.length,
        ...(sampleError ? { sampleError } : {}),
        kept: /** @type {ScoredWorkflowJob[]} */ (kept),
      };
    }
  );

  const stepSummary = {
    screenedCount: screened.screenedCount,
    failedCount: screened.failedCount,
    droppedCount: screened.droppedCount,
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
