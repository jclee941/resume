import { submitToAtsDryRunOnly } from './application-platform-catalog.js';
import { submitViaAtsContainer } from './ats-container-submit.js';
import { submitWithBrowserRendering } from './browser-rendering-submit.js';
import { submitJobKoreaApplication } from './jobkorea-submit.js';
import { submitRememberApplication } from './remember-submit.js';
import { submitWantedApplication } from './wanted-submit.js';

/**
 * @typedef {{
 *   id?: string;
 *   [key: string]: unknown;
 * }} SubmitResume
 *
 * @typedef {{
 *   env: Record<string, unknown> & {
 *     MYBROWSER?: import('@cloudflare/puppeteer').BrowserWorker;
 *     ATS_RUNNER?: import('./ats-container-submit.js').AtsRunnerNamespace;
 *     SESSIONS: { get: Function; put: Function };
 *     ENCRYPTION_KEY?: string;
 *   } & import('./jobkorea-submit.js').JobKoreaSubmitEnv;
 * }} SubmitContext
 *
 * @typedef {{
 *   success: boolean;
 *   error?: string | null;
 *   platform?: string;
 *   platformResponse?: unknown;
 *   requiresBrowserAutomation?: boolean;
 *   [key: string]: unknown;
 * }} SubmitResult
 *
 * @typedef {{
 *   sourceUrl?: string;
 *   job?: Record<string, unknown>;
 *   preview?: boolean;
 *   dryRun?: boolean;
 *   submitJobKorea?: typeof submitJobKoreaApplication;
 * }} SubmitterOptions
 *
 * @typedef {{
 *   platform: string;
 *   jobId: string;
 *   sourceUrl?: string;
 *   resume?: SubmitResume | null;
 *   coverLetter?: string;
 *   job?: Record<string, unknown>;
 *   preview?: boolean;
 *   dryRun?: boolean;
 * }} SubmitApplicationParams
 */

/**
 * @param {SubmitContext} ctx
 * @param {SubmitApplicationParams} params
 * @returns {Promise<SubmitResult>}
 */
export async function submitApplication(
  ctx,
  { platform, jobId, sourceUrl, resume, coverLetter, job, preview, dryRun }
) {
  const normalizedJob = {
    ...(job || {}),
    id: job?.id || jobId,
    sourceUrl: job?.sourceUrl || sourceUrl || '',
  };
  /** @type {() => Promise<SubmitResult>} */
  const externalAtsSubmit = async () => {
    if (ctx.env?.ATS_RUNNER && !preview) {
      return submitViaAtsContainer(ctx, {
        platform,
        job: normalizedJob,
        resume,
        coverLetter,
        dryRun: dryRun === true,
      });
    }
    return submitToAtsDryRunOnly(platform);
  };

  /** @type {Record<string, () => Promise<SubmitResult> | SubmitResult>} */
  const submitters = {
    wanted: () => submitToWanted(ctx, jobId, resume, coverLetter),
    linkedin: () => submitToLinkedIn(ctx, jobId, resume, coverLetter),
    remember: () => submitToRemember(ctx, jobId, resume, coverLetter),
    jobkorea: () =>
      submitToJobKorea(ctx, jobId, resume, coverLetter, { preview, job: normalizedJob, dryRun }),
    saramin: () =>
      submitToSaramin(ctx, jobId, resume, coverLetter, { sourceUrl, job: normalizedJob }),
    greenhouse: externalAtsSubmit,
    lever: externalAtsSubmit,
    ashby: externalAtsSubmit,
    greeting: externalAtsSubmit,
  };
  const submitter = submitters[platform];
  if (!submitter) {
    return {
      success: false,
      platform,
      requiresBrowserAutomation: true,
      networkWrite: false,
      targetUrl: normalizedJob.sourceUrl,
      coverLetter,
      error: `Unsupported automated portal (${platform}) — Gemini draft attached for manual submission.`,
    };
  }
  try {
    return await submitter();
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Wanted's apply attaches the account's profile resume and takes no cover letter.
 * @param {SubmitContext} ctx
 * @param {string} jobId
 * @param {SubmitResume | null | undefined} _resume
 * @param {string} [_coverLetter]
 * @returns {Promise<SubmitResult>}
 */
export async function submitToWanted(ctx, jobId, _resume, _coverLetter) {
  return submitWantedApplication(ctx.env, jobId);
}

/**
 * @param {SubmitContext} _ctx
 * @param {string} _jobId
 * @param {SubmitResume | null | undefined} _resume
 * @param {string} [_coverLetter]
 * @returns {Promise<SubmitResult>}
 */
export async function submitToLinkedIn(_ctx, _jobId, _resume, _coverLetter) {
  return browserAutomationRequired('linkedin', 'LinkedIn Easy Apply');
}

/**
 * Remember applies with the open profile, so the resume and cover letter are not sent.
 * @param {SubmitContext} ctx
 * @param {string} jobId
 * @param {SubmitResume | null | undefined} _resume
 * @param {string} [_coverLetter]
 * @returns {Promise<SubmitResult>}
 */
export async function submitToRemember(ctx, jobId, _resume, _coverLetter) {
  return submitRememberApplication(ctx.env, jobId);
}

/**
 * JobKorea 즉시지원 sends the account's stored resume. If a posting asks for a company form,
 * screening questions, or homepage/email application outside 즉시지원, returns a manual handoff
 * carrying the external target URL and generated cover-letter draft.
 * `preview` stops at the OnPass popup without applying.
 * @param {SubmitContext} ctx
 * @param {string} jobId
 * @param {SubmitResume | null | undefined} _resume
 * @param {string} [coverLetter]
 * @param {SubmitterOptions} [options]
 * @returns {Promise<SubmitResult>}
 */
export async function submitToJobKorea(ctx, jobId, _resume, coverLetter, options = {}) {
  const runSubmit = options.submitJobKorea ?? submitJobKoreaApplication;
  const result = await runSubmit(ctx.env, jobId, {
    preview: options.preview === true,
  });
  const needsManualHandoff =
    result.customForm === true ||
    result.applyMode === 'homepage' ||
    result.applyMode === 'email' ||
    /company form|screening questions/i.test(String(result.error || ''));
  if (!options.preview && result.skipped && needsManualHandoff) {
    return {
      success: false,
      platform: 'jobkorea',
      requiresBrowserAutomation: true,
      networkWrite: false,
      targetUrl: String(result.targetUrl || options.sourceUrl || options.job?.sourceUrl || ''),
      coverLetter,
      error: result.error,
    };
  }
  return result;
}

/**
 * @param {SubmitContext} ctx
 * @param {string} jobId
 * @param {SubmitResume | null | undefined} resume
 * @param {string} [coverLetter]
 * @param {SubmitterOptions} [options]
 * @returns {Promise<SubmitResult>}
 */
export async function submitToSaramin(ctx, jobId, resume, coverLetter, options = {}) {
  return submitWithBrowserRendering(ctx, {
    platform: 'saramin',
    jobId,
    sourceUrl: options.sourceUrl,
    resume,
    coverLetter,
    job: options.job,
  });
}

/**
 * @param {string} platform
 * @param {string} label
 * @returns {SubmitResult}
 */
function browserAutomationRequired(platform, label) {
  return {
    success: false,
    error: `${label} requires browser automation; the workflow recorded a handoff instead of submitting.`,
    platform,
    requiresBrowserAutomation: true,
  };
}
