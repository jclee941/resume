import { loadMatchingConfig } from '../../workflows/application/matching-config.js';
import { LiteLlmClient, isLiteLlmConfigured } from './litellm-client.js';
import { loadMasterResumeData, summarizeMasterResume } from './resume-context.js';

const MAX_JD_CHARS = 3_000;
const DEFAULT_MAX_JOBS = 15;
const DEFAULT_CONCURRENCY = 4;

/**
 * @typedef {{
 *   screened: true;
 *   fitScore: number;
 *   recommendation: 'apply' | 'review' | 'skip';
 *   summary: string;
 *   reasons: string[];
 *   concerns: string[];
 *   tailoredAngle: string;
 *   model: string;
 * }} LlmScreeningResult
 *
 * @typedef {{
 *   screened: false;
 *   reason: string;
 *   error?: string;
 * }} LlmScreeningSkipped
 *
 * @typedef {LlmScreeningResult | LlmScreeningSkipped} LlmScreeningOutcome
 *
 * @typedef {Record<string, unknown> & {
 *   id?: string | number;
 *   company?: string;
 *   position?: string;
 *   title?: string;
 *   source?: string;
 *   platform?: string;
 *   location?: string;
 *   experience?: string | number;
 *   description?: string;
 *   matchScore?: number;
 * }} ScreenableJob
 *
 * @typedef {{
 *   client?: LiteLlmClient;
 *   resumeSummary?: ReturnType<typeof summarizeMasterResume>;
 *   matchingConfig?: import('../../workflows/application/matching-config.js').MatchingConfig;
 *   maxJobs?: number;
 *   concurrency?: number;
 *   budgetMs?: number;
 *   timeoutMs?: number;
 *   clock?: () => number;
 * }} ScreenOptions
 */

const SYSTEM_PROMPT = [
  'You are a strict job-fit screener for a South Korean financial-sector security infrastructure and security operations engineer.',
  'Evaluate the posting ONLY against the verified candidate resume summary and exclusion policies provided.',
  'Never fabricate skills, experience, degrees, or quantitative metrics.',
  'Never include percentages, ratios, multipliers, or numeric performance claims in your text fields.',
  'Flag dealbreakers clearly: mandatory bachelor degree without equivalent-experience waiver, DevOps/SRE/cloud-only/ISMS-P/privacy/compliance/GRC/lead/manager/shift-heavy roles, or clearly unrelated domains.',
  'Return a single JSON object with keys:',
  '- fitScore: integer 0..100',
  '- recommendation: "apply" | "review" | "skip"',
  '- summary: concise Korean summary (<= 220 chars, no markdown)',
  '- reasons: array of up to 3 short Korean strings (strengths)',
  '- concerns: array of up to 3 short Korean strings (gaps or risks)',
  '- tailoredAngle: concise Korean positioning angle for resume/cover letter (<= 240 chars)',
].join('\n');

/**
 * @param {unknown} value
 * @param {number} maxLen
 * @returns {string}
 */
function clipText(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\s+/g, ' ').slice(0, maxLen);
}

/**
 * @param {unknown} value
 * @returns {string[]}
 */
function normalizeStringList(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => clipText(item, 140))
    .filter(Boolean)
    .slice(0, 3);
}

/**
 * @param {unknown} value
 * @param {number} score
 * @returns {'apply' | 'review' | 'skip'}
 */
function normalizeRecommendation(value, score) {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (normalized === 'apply' || normalized === 'review' || normalized === 'skip') {
    return normalized;
  }
  if (score >= 70) return 'apply';
  if (score >= 50) return 'review';
  return 'skip';
}

/**
 * @param {Record<string, unknown>} raw
 * @param {string} model
 * @returns {LlmScreeningResult}
 */
function normalizeScreeningResult(raw, model) {
  const rawScore = Number(raw.fitScore);
  const fitScore = Number.isFinite(rawScore)
    ? Math.max(0, Math.min(100, Math.round(rawScore)))
    : 50;
  return {
    screened: true,
    fitScore,
    recommendation: normalizeRecommendation(raw.recommendation, fitScore),
    summary: clipText(raw.summary, 220) || '이력서 기반 적합도 검토가 완료되었습니다.',
    reasons: normalizeStringList(raw.reasons),
    concerns: normalizeStringList(raw.concerns),
    tailoredAngle: clipText(raw.tailoredAngle, 240),
    model,
  };
}

/**
 * @param {ScreenableJob} job
 * @param {ReturnType<typeof summarizeMasterResume>} resumeSummary
 * @param {import('../../workflows/application/matching-config.js').MatchingConfig} matchingConfig
 * @returns {string}
 */
function buildScreeningUserPrompt(job, resumeSummary, matchingConfig) {
  const jd =
    typeof job.description === 'string' ? job.description.trim().slice(0, MAX_JD_CHARS) : '';
  return [
    '## Candidate Resume Summary (verified facts only)',
    `Summary: ${resumeSummary.summary || '(not provided)'}`,
    `Skills: ${resumeSummary.skills || matchingConfig.skills.join(', ')}`,
    `Experience:\n${resumeSummary.experience || '(not provided)'}`,
    `Education: ${resumeSummary.education || '(bachelor degree pending)'}`,
    `Certifications: ${resumeSummary.certifications || '(none listed)'}`,
    '',
    '## Hard Exclusion Policies',
    `excludeDegreeRequired: ${matchingConfig.excludeDegreeRequired}`,
    `excludeTitleKeywords: ${matchingConfig.excludeTitleKeywords.join(', ')}`,
    `excludeCompanies: ${matchingConfig.excludeCompanies.join(', ')}`,
    `preferredLocations: ${matchingConfig.preferredLocations.join(', ')}`,
    '',
    '## Job Posting',
    `Company: ${clipText(job.company, 120) || 'Unknown'}`,
    `Position: ${clipText(job.position || job.title, 180) || 'Unknown'}`,
    `Platform: ${clipText(job.source || job.platform, 40) || 'unknown'}`,
    `Location: ${clipText(job.location, 120) || '(unspecified)'}`,
    `Experience Required: ${job.experience != null ? String(job.experience) : '(unspecified)'}`,
    `Description:\n${jd || '(detail text unavailable; evaluate cautiously)'}`,
  ].join('\n');
}

/**
 * Screens a single job posting using the configured LiteLLM screening model.
 * @param {import('./litellm-client.js').LiteLlmEnv & import('./resume-context.js').ResumeContextEnv} env
 * @param {ScreenableJob} job
 * @param {ScreenOptions} [options]
 * @returns {Promise<LlmScreeningOutcome>}
 */
export async function screenJobWithGemini(env, job, options = {}) {
  const client = options.client ?? new LiteLlmClient(env);
  if (!options.client && !isLiteLlmConfigured(env)) {
    return { screened: false, reason: 'litellm_not_configured' };
  }
  if (!client.isConfigured()) {
    return { screened: false, reason: 'litellm_not_configured' };
  }

  const resumeSummary =
    options.resumeSummary ?? summarizeMasterResume(await loadMasterResumeData(env));
  const matchingConfig = options.matchingConfig ?? (await loadMatchingConfig(env));

  try {
    const response = await client.chatJson({
      models: client.screeningModels,
      temperature: 0.1,
      maxTokens: 2_048,
      timeoutMs: options.timeoutMs ?? 25_000,
      reasoningEffort: 'low',
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: buildScreeningUserPrompt(job, resumeSummary, matchingConfig) },
      ],
    });
    return normalizeScreeningResult(response.data, response.model);
  } catch (error) {
    return {
      screened: false,
      reason: 'screening_failed',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Screens up to `maxJobs` postings with bounded concurrency. Individual failures record
 * `llmScreeningError` without discarding successful entries.
 * @param {import('./litellm-client.js').LiteLlmEnv & import('./resume-context.js').ResumeContextEnv} env
 * @param {ScreenableJob[]} jobs
 * @param {ScreenOptions} [options]
 * @returns {Promise<{ screenedCount: number; failedCount: number; budgetSkippedCount?: number; skippedReason?: string; jobs: Array<ScreenableJob & { llmScreening?: LlmScreeningResult; llmFitScore?: number; llmScreeningError?: string }> }>}
 */
export async function screenJobsBatch(env, jobs, options = {}) {
  const client = options.client ?? new LiteLlmClient(env);
  if (!client.isConfigured()) {
    return {
      screenedCount: 0,
      failedCount: 0,
      skippedReason: 'litellm_not_configured',
      jobs: [...jobs],
    };
  }

  const maxJobs = Math.max(0, options.maxJobs ?? DEFAULT_MAX_JOBS);
  const concurrency = Math.max(1, Math.min(4, options.concurrency ?? DEFAULT_CONCURRENCY));
  const perCallTimeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : 25_000;
  const clock = options.clock ?? Date.now;
  const deadline =
    typeof options.budgetMs === 'number' && options.budgetMs > 0
      ? clock() + options.budgetMs
      : null;
  const resumeSummary =
    options.resumeSummary ?? summarizeMasterResume(await loadMasterResumeData(env));
  const matchingConfig = options.matchingConfig ?? (await loadMatchingConfig(env));

  const targets = jobs.slice(0, maxJobs);
  const remainder = jobs.slice(maxJobs);
  /** @type {Array<ScreenableJob & { llmScreening?: LlmScreeningResult; llmFitScore?: number; llmScreeningError?: string }>} */
  const results = new Array(targets.length);
  let cursor = 0;
  let screenedCount = 0;
  let failedCount = 0;
  let budgetSkippedCount = 0;

  async function worker() {
    while (cursor < targets.length) {
      if (deadline !== null && clock() >= deadline) break;
      const idx = cursor;
      cursor += 1;
      const job = targets[idx];
      const remainingMs = deadline !== null ? deadline - clock() : null;
      if (remainingMs !== null && remainingMs < 5_000) {
        results[idx] = job;
        budgetSkippedCount += 1;
        break;
      }
      const outcome = await screenJobWithGemini(env, job, {
        client,
        resumeSummary,
        matchingConfig,
        timeoutMs:
          remainingMs !== null ? Math.min(perCallTimeoutMs, remainingMs) : perCallTimeoutMs,
      });
      if (outcome.screened) {
        screenedCount += 1;
        results[idx] = { ...job, llmScreening: outcome, llmFitScore: outcome.fitScore };
      } else {
        failedCount += 1;
        results[idx] = {
          ...job,
          ...(outcome.error ? { llmScreeningError: outcome.error } : {}),
        };
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, () => worker()));

  for (let i = 0; i < targets.length; i += 1) {
    if (results[i] === undefined) {
      results[i] = targets[i];
      budgetSkippedCount += 1;
    }
  }

  return {
    screenedCount,
    failedCount,
    ...(budgetSkippedCount > 0 ? { budgetSkippedCount } : {}),
    jobs: [...results, ...remainder],
  };
}
