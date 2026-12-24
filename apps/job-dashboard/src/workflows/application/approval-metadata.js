const FOREIGN_ATS_PLATFORMS = new Set(['greenhouse', 'lever', 'ashby', 'greeting']);
const SERVER_ATS_CAPABILITY = Symbol('serverAtsCapability');
const FOREIGN_COMPANY_PACKET_PATH =
  'packages/data/resumes/applications/foreign-company/foreign_company_security_sre_packet.json';

/**
 * @typedef {{
 *   platform: string;
 *   mode: string;
 *   canSubmit: boolean;
 *   dryRunFirst?: boolean;
 * }} ServerAtsCapability
 *
 * @typedef {{
 *   score: number | null;
 *   source: string;
 *   adapterCapability: ServerAtsCapability | null;
 *   packetPath: string | null;
 *   approvalMode?: string;
 *   status?: string;
 *   sourceUrl?: string;
 *   applicationUrl?: string;
 *   location?: string;
 *   description?: string;
 *   llmScreening?: Record<string, unknown>;
 *   sourceRecordId?: string;
 *   humanApproval?: {
 *     status: string;
 *     destination: string;
 *   };
 * }} ApprovalMetadata
 *
 * @typedef {{
 *   id?: string | number;
 *   source?: string;
 *   matchScore: number;
 *   platform?: string;
 *   dryRun?: boolean;
 *   atsStub?: boolean;
 *   packetPath?: string;
 *   applicationPacketPath?: string;
 *   packet?: { source?: { path?: string } };
 *   [key: string]: unknown;
 *   [key: symbol]: unknown;
 * }} ScoredJob
 */

/**
 * @param {Record<string, unknown>} job
 * @param {unknown} capability
 * @returns {Record<string, unknown>}
 */
export function attachServerAtsCapability(job, capability) {
  return { ...job, [SERVER_ATS_CAPABILITY]: capability };
}

/**
 * Tallies a gate result that neither approves nor leaves a decision pending.
 * @param {{ jobsRejected: number; jobsAlreadyRequested?: number; jobsAlreadyApplied?: number; jobsPreviouslyFailed?: number }} stats
 * @param {string} status
 * @returns {void}
 */
export function countSkippedOutcome(stats, status) {
  if (status === 'rejected') stats.jobsRejected++;
  else if (status === 'already-requested') {
    stats.jobsAlreadyRequested = (stats.jobsAlreadyRequested ?? 0) + 1;
  } else if (status === 'already-applied') {
    stats.jobsAlreadyApplied = (stats.jobsAlreadyApplied ?? 0) + 1;
  } else if (status === 'previously-failed') {
    stats.jobsPreviouslyFailed = (stats.jobsPreviouslyFailed ?? 0) + 1;
  }
}

/**
 * @param {ApprovalMetadata} metadata
 * @param {ScoredJob} job
 * @returns {ApprovalMetadata}
 */
export function withHumanApproval(metadata, job) {
  return {
    ...metadata,
    humanApproval: {
      status: 'approved',
      destination: toOptionalString(job?.source ?? job?.platform) ?? 'unknown',
    },
  };
}

/**
 * @param {ScoredJob} job
 * @returns {ApprovalMetadata}
 */
export function buildApprovalMetadata(job) {
  const source = toOptionalString(job?.source ?? job?.platform) ?? 'unknown';
  const sourceUrl = toOptionalString(job?.sourceUrl ?? job?.url);
  const applicationUrl = toOptionalString(job?.applicationUrl) ?? sourceUrl;
  const location = toOptionalString(job?.location);
  const rawDescription = typeof job?.description === 'string' ? job.description.trim() : '';
  const description = rawDescription ? rawDescription.slice(0, 4_000) : null;
  const llmScreening =
    job?.llmScreening && typeof job.llmScreening === 'object' && !Array.isArray(job.llmScreening)
      ? /** @type {Record<string, unknown>} */ (job.llmScreening)
      : null;
  const sourceRecordId = toOptionalString(job?.sourceRecordId);

  return {
    score: toFiniteNumber(job?.matchScore),
    source,
    adapterCapability: createServerAdapterCapability(job, source),
    packetPath: normalizePacketPath(job, source),
    ...(sourceUrl ? { sourceUrl } : {}),
    ...(applicationUrl ? { applicationUrl } : {}),
    ...(location ? { location } : {}),
    ...(description ? { description } : {}),
    ...(llmScreening ? { llmScreening } : {}),
    ...(sourceRecordId ? { sourceRecordId } : {}),
  };
}

/**
 * @param {ScoredJob} job
 * @param {string} source
 * @returns {ServerAtsCapability | null}
 */
function createServerAdapterCapability(job, source) {
  if (!FOREIGN_ATS_PLATFORMS.has(source)) return null;
  const capability = /** @type {Record<string, unknown> | null | undefined} */ (
    job?.[SERVER_ATS_CAPABILITY]
  );
  if (capability && typeof capability === 'object' && !Array.isArray(capability)) {
    return {
      platform: source,
      mode: toOptionalString(capability.mode) ?? 'manual-review',
      canSubmit: capability.canSubmit === true,
      dryRunFirst: capability.dryRunFirst !== false,
    };
  }
  return {
    platform: source,
    mode: job?.dryRun === true || job?.atsStub === true ? 'dry-run' : 'manual-review',
    canSubmit: false,
  };
}

/**
 * @param {ScoredJob} job
 * @param {string} source
 * @returns {string | null}
 */
function normalizePacketPath(job, source) {
  const packetPath = toOptionalString(
    job?.packetPath ?? job?.applicationPacketPath ?? job?.packet?.source?.path
  );
  if (packetPath) return packetPath;
  return FOREIGN_ATS_PLATFORMS.has(source) ? FOREIGN_COMPANY_PACKET_PATH : null;
}

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function toFiniteNumber(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function toOptionalString(value) {
  return typeof value === 'string' && value.trim() ? value : null;
}
