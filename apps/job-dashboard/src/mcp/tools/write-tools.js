import { z } from 'zod';
import { VALID_STATUSES } from '../../handlers/applications/statuses.js';
import { DISCOVERED_JOB_STATUSES } from '../../handlers/public-jobs/list-operation.js';
import { PUBLIC_JOB_SOURCES } from '../../services/public-jobs/collect.js';
import { RESUME_SYNC_PLATFORMS } from '../../services/resume-platform-sync/index.js';
import {
  ALLOWED_DEFECT_SCOPES,
  ALLOWED_DEFECT_SEVERITIES,
} from '../../services/t3-defect-webhook/index.js';
import { registerApiTool, writeHints } from '../tool-kit.js';

const INSTANCE_ID = z.string().min(1).max(128).describe('Application workflow instance id');
const SESSION_PLATFORMS = ['wanted', 'jobkorea', 'remember'];
const HISTORY_PLATFORMS = [...SESSION_PLATFORMS];

/**
 * Tools that change state. Each one calls the same route as its REST endpoint,
 * so the real-submit gate, approval rules and validation are not re-implemented.
 * @param {import('@modelcontextprotocol/server').McpServer} server
 * @param {import('../internal-api.js').InternalApi} api
 */
export function registerWriteTools(server, api) {
  registerApiTool(server, {
    name: 'run_auto_apply',
    title: 'Run auto-apply',
    description:
      'Run auto-apply (POST /api/auto-apply/run). dryRun defaults to true and only previews. A real submit (dryRun false) is rejected unless it carries exactly one explicit candidate, explicitSubmit, submitOptIn and an approvalId matching that candidate.',
    inputSchema: z.object({
      dryRun: z.boolean().default(true),
      platforms: z.array(z.string().min(1)).max(10).optional(),
      keywords: z.array(z.string().min(1)).max(20).optional(),
      maxApplications: z.number().int().min(1).max(50).optional(),
      candidates: z.array(z.record(z.string(), z.unknown())).max(20).optional(),
      explicitSubmit: z.boolean().optional(),
      submitOptIn: z.boolean().optional(),
      approvalId: z.string().min(1).max(128).optional(),
    }),
    annotations: writeHints({ destructive: true, external: true }),
    run: (args) => api.call('POST', '/api/auto-apply/run', { body: args }),
  });

  registerApiTool(server, {
    name: 'approve_application',
    title: 'Approve application workflow',
    description:
      'Record an approval for the pending approval requests of an application workflow instance. This authorizes a later real submission.',
    inputSchema: z.object({ instanceId: INSTANCE_ID }),
    annotations: writeHints({ destructive: true, idempotent: true }),
    run: ({ instanceId }) =>
      api.call('POST', `/api/workflows/application/${encodeURIComponent(instanceId)}/approve`),
  });

  registerApiTool(server, {
    name: 'reject_application',
    title: 'Reject application workflow',
    description:
      'Record a rejection for the pending approval requests of an application workflow instance.',
    inputSchema: z.object({ instanceId: INSTANCE_ID }),
    annotations: writeHints({ idempotent: true }),
    run: ({ instanceId }) =>
      api.call('POST', `/api/workflows/application/${encodeURIComponent(instanceId)}/reject`),
  });

  registerApiTool(server, {
    name: 'update_application_status',
    title: 'Set application status',
    description: 'Set the status of one application and append a timeline entry.',
    inputSchema: z.object({
      id: z.string().min(1).max(128).describe('Application id'),
      status: z.enum(VALID_STATUSES),
      note: z.string().max(1000).optional(),
    }),
    annotations: writeHints({ idempotent: true }),
    run: ({ id, status, note }) =>
      api.call('PUT', `/api/applications/${encodeURIComponent(id)}/status`, {
        body: { status, note },
      }),
  });

  registerApiTool(server, {
    name: 'start_resume_sync',
    title: 'Start resume sync',
    description:
      'Start the resume sync workflow (master resume to Wanted/JobKorea). dryRun defaults to true and writes nothing to the platforms. Returns the workflow instance id.',
    inputSchema: z.object({
      dryRun: z.boolean().default(true),
      platforms: z.array(z.enum(RESUME_SYNC_PLATFORMS)).min(1).optional(),
    }),
    annotations: writeHints({ destructive: true, external: true }),
    run: (args) => api.call('POST', '/api/workflows/resume-sync', { body: args }),
  });

  registerApiTool(server, {
    name: 'start_job_crawl',
    title: 'Start job crawl',
    description:
      'Start the job crawling workflow. dryRun defaults to true. Returns the workflow instance id; poll it with get_workflow_instance.',
    inputSchema: z.object({
      dryRun: z.boolean().default(true),
      platforms: z.array(z.string().min(1)).min(1).max(10).optional(),
      keywords: z.array(z.string().min(1)).max(20).optional(),
    }),
    annotations: writeHints({ destructive: true, external: true }),
    run: ({ dryRun, platforms, keywords }) =>
      api.call('POST', '/api/workflows/job-crawling', {
        body: { dryRun, platforms, searchCriteria: keywords ? { keywords } : undefined },
      }),
  });

  registerApiTool(server, {
    name: 'sync_application_history',
    title: 'Sync application history',
    description:
      'Pull the real application history from Wanted, JobKorea and Remember into D1 applications (POST /api/applications/sync). Upserts by (source, job_id) so it is safe to repeat, never deletes rows, and reports a per-platform error when a session is missing or expired. Returns counts only.',
    inputSchema: z.object({
      platforms: z.array(z.enum(HISTORY_PLATFORMS)).min(1).optional(),
    }),
    annotations: writeHints({ idempotent: true, external: true }),
    run: (args) => api.call('POST', '/api/applications/sync', { body: args }),
  });

  registerApiTool(server, {
    name: 'refresh_platform_session',
    title: 'Refresh platform session',
    description:
      'Mint a fresh login session for a job platform and store it in KV. For remember, when PUSHBULLET_API_KEY is configured, automatically reads the SMS OTP via Pushbullet and returns HTTP 200; when unconfigured or Pushbullet falls back, starts an encrypted SMS MFA challenge and returns HTTP 202.',
    inputSchema: z.object({ platform: z.enum(SESSION_PLATFORMS) }),
    annotations: writeHints({ destructive: true, external: true }),
    run: ({ platform }) => api.call('POST', `/api/${platform}/refresh-session`),
  });

  registerApiTool(server, {
    name: 'verify_remember_mfa',
    title: 'Verify Remember SMS MFA',
    description:
      'Complete a pending Remember SMS MFA challenge (POST /api/remember/mfa/verify) with the 4-8 digit OTP code and persist auth:remember in KV. When triggerSync is omitted or true (default), triggers a live (dryRun: false) Remember resume sync workflow.',
    inputSchema: z.object({
      code: z
        .string()
        .regex(/^\d{4,8}$/)
        .describe('4-8 digit SMS verification code'),
      triggerSync: z
        .boolean()
        .default(true)
        .describe('Trigger a live (dryRun: false) Remember resume sync on verification success'),
    }),
    annotations: writeHints({ destructive: true, external: true }),
    run: (args) => api.call('POST', '/api/remember/mfa/verify', { body: args }),
  });

  registerApiTool(server, {
    name: 'collect_public_jobs',
    title: 'Collect discovered jobs',
    description:
      'Trigger on-demand collection across public-sector, big-tech, GreetingHR, Jumpit, and JobKorea discovery sources into D1 job_search_results.',
    inputSchema: z.object({
      sources: z.array(z.enum(PUBLIC_JOB_SOURCES)).min(1).optional(),
    }),
    annotations: writeHints({ idempotent: true, external: true }),
    run: ({ sources }) =>
      api.call('POST', '/api/public-jobs/collect', {
        body: sources ? { sources } : undefined,
      }),
  });

  registerApiTool(server, {
    name: 'update_discovered_job_status',
    title: 'Set discovered job status',
    description:
      'Set the review status of a discovered posting in job_search_results (e.g. saved, applied, dismissed).',
    inputSchema: z.object({
      id: z.string().min(1).max(128).describe('Discovered job id'),
      status: z.enum(DISCOVERED_JOB_STATUSES),
    }),
    annotations: writeHints({ idempotent: true }),
    run: ({ id, status }) =>
      api.call('PUT', `/api/public-jobs/${encodeURIComponent(id)}/status`, {
        body: { status },
      }),
  });

  registerApiTool(server, {
    name: 'report_defect',
    title: 'Report observed defect to T3 Code',
    description:
      'Emit a signed HMAC-SHA256 defect report to the configured T3 Code defect webhook (POST /api/ops/defect-reports). Bypasses cooldown for explicit operator reports.',
    inputSchema: z.object({
      observed: z.string().min(1).max(1200).describe('Observed defect details'),
      scope: z.enum(ALLOWED_DEFECT_SCOPES).optional(),
      stage: z.string().min(1).max(48).optional(),
      errorType: z.string().min(1).max(48).optional(),
      severity: z.enum(ALLOWED_DEFECT_SEVERITIES).optional(),
      platform: z.string().min(1).max(32).optional(),
      workflowId: z.string().min(1).max(96).optional(),
      summary: z.string().min(1).max(300).optional(),
      reporter: z.string().min(1).max(80).optional(),
      idempotencyKey: z.string().min(1).max(128).optional(),
      evidence: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
    }),
    annotations: writeHints({ external: true }),
    run: (args) => api.call('POST', '/api/ops/defect-reports', { body: args }),
  });
}
