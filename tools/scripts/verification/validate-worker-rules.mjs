import assert from 'node:assert/strict';
import { parse, printParseErrorCode } from 'jsonc-parser';

/**
 * @typedef {{
 *   binding: string;
 *   [key: string]: unknown;
 * }} BindingItem
 *
 * @typedef {{
 *   binding: string;
 *   name: string;
 *   class_name: string;
 *   [key: string]: unknown;
 * }} WorkflowItem
 *
 * @typedef {{
 *   queue: string;
 *   binding: string;
 *   [key: string]: unknown;
 * }} QueueProducer
 *
 * @typedef {{
 *   queue: string;
 *   dead_letter_queue: string;
 *   [key: string]: unknown;
 * }} QueueConsumer
 *
 * @typedef {{
 *   producers?: QueueProducer[];
 *   consumers?: QueueConsumer[];
 *   [key: string]: unknown;
 * }} QueuesConfig
 *
 * @typedef {{
 *   name: string;
 *   main: string;
 *   compatibility_date: string;
 *   assets: { directory: string; binding: string };
 *   vars: Record<string, string>;
 *   routes: unknown[];
 *   triggers: { crons: string[] };
 *   ai: { binding: string };
 *   browser: { binding: string };
 *   d1_databases: BindingItem[];
 *   kv_namespaces: BindingItem[];
 *   containers?: Array<{ class_name: string; image: string; instance_type?: string; max_instances?: number }>;
 *   durable_objects: { bindings: Array<{ name: string; class_name: string }> };
 *   migrations: Array<{ tag: string; new_classes?: string[]; new_sqlite_classes?: string[] }>;
 *   workflows: WorkflowItem[];
 *   queues: QueuesConfig;
 *   env?: {
 *     production?: unknown;
 *     preview?: WorkerConfig;
 *     [key: string]: unknown;
 *   };
 *   [key: string]: unknown;
 * }} WorkerConfig
 */

const REQUIRED_WORKFLOWS = [
  ['APPLICATION_WORKFLOW', 'application-workflow', 'ApplicationWorkflow'],
  ['CLEANUP_WORKFLOW', 'cleanup-workflow', 'CleanupWorkflow'],
  ['DAILY_REPORT_WORKFLOW', 'daily-report-workflow', 'DailyReportWorkflow'],
  ['HEALTH_CHECK_WORKFLOW', 'health-check-workflow', 'HealthCheckWorkflow'],
  ['JOB_CRAWLING_WORKFLOW', 'job-crawling-workflow', 'JobCrawlingWorkflow'],
  ['RESUME_SYNC_WORKFLOW', 'resume-sync-workflow', 'ResumeSyncWorkflow'],
];

const REQUIRED_QUEUE_PRODUCERS = [
  { queue: 'crawl-tasks', binding: 'CRAWL_TASKS' },
  { queue: 'notifications', binding: 'NOTIFICATION_QUEUE' },
];

const REQUIRED_QUEUE_CONSUMERS = [
  { queue: 'crawl-tasks', dead_letter_queue: 'crawl-tasks-dlq' },
  { queue: 'notifications', dead_letter_queue: 'notifications-dlq' },
];

const PREVIEW_FORBIDDEN_KEYS = [
  'ai',
  'browser',
  'containers',
  'd1_databases',
  'durable_objects',
  'kv_namespaces',
  'migrations',
  'queues',
  'workflows',
];

/**
 * @param {string | WorkerConfig} input
 * @returns {WorkerConfig}
 */
function parseConfiguration(input) {
  if (typeof input !== 'string') return input;
  /** @type {import('jsonc-parser').ParseError[]} */
  const errors = [];
  const config = parse(input, errors, { allowTrailingComma: true });
  if (errors.length > 0) {
    const detail = errors.map(({ error }) => printParseErrorCode(error)).join(', ');
    throw new Error(`JSONC parse failed: ${detail}`);
  }
  return config;
}

/**
 * @param {WorkerConfig} config
 * @param {string} key
 * @param {string[]} expected
 * @returns {void}
 */
function requireBindings(config, key, expected) {
  const bindings = /** @type {BindingItem[]} */ (config[key]);
  assert.ok(Array.isArray(bindings), `${key} must be an array`);
  const actual = bindings.map(({ binding }) => binding).sort();
  assert.deepEqual(actual, [...expected].sort(), `${key} binding inventory mismatch`);
}

/**
 * @param {QueuesConfig | undefined} queues
 * @returns {void}
 */
function requireQueueTopology(queues) {
  assert.ok(queues && typeof queues === 'object', 'queues must be explicit');
  assert.deepEqual(
    (queues.producers ?? []).map(({ queue, binding }) => ({ queue, binding })),
    REQUIRED_QUEUE_PRODUCERS,
    'queue producer inventory mismatch'
  );
  assert.deepEqual(
    (queues.consumers ?? []).map(({ queue, dead_letter_queue }) => ({ queue, dead_letter_queue })),
    REQUIRED_QUEUE_CONSUMERS,
    'queue consumer inventory mismatch'
  );
}

/**
 * @param {string | WorkerConfig} input
 * @returns {Record<string, unknown>}
 */
export function validateWorkerConfiguration(input) {
  const config = parseConfiguration(input);
  assert.equal(config.name, 'resume', 'production Worker name must be resume');
  assert.equal(config.main, 'apps/portfolio/entry.js', 'main must be root-relative');
  assert.equal(config.compatibility_date, '2026-04-29', 'compatibility_date mismatch');
  assert.equal(config.assets?.directory, 'apps/portfolio/assets', 'assets must be root-relative');
  assert.equal(config.assets?.binding, 'ASSETS', 'ASSETS binding missing');
  assert.equal(config.vars?.ENVIRONMENT, 'production', 'production vars missing');
  assert.deepEqual(
    config.routes,
    [{ pattern: 'resume.jclee.me', custom_domain: true }],
    'production routes mismatch'
  );
  assert.deepEqual(config.triggers?.crons, ['0 21 * * *', '0 * * * *'], 'production cron mismatch');
  assert.equal(config.ai?.binding, 'AI', 'AI binding missing');
  assert.equal(config.browser?.binding, 'MYBROWSER', 'Browser binding missing');
  requireBindings(config, 'd1_databases', ['JOB_DB']);
  requireBindings(config, 'kv_namespaces', ['NONCE_KV', 'RATE_LIMIT_KV', 'SESSIONS']);
  assert.deepEqual(
    config.containers?.map(({ class_name, image }) => ({ class_name, image })),
    [
      {
        class_name: 'AtsRunnerContainer',
        image: './apps/job-dashboard/containers/ats-runner/Dockerfile',
      },
    ],
    'containers binding mismatch'
  );
  assert.deepEqual(
    config.durable_objects?.bindings,
    [
      { name: 'BROWSER_SESSION', class_name: 'BrowserSessionDO' },
      { name: 'ATS_RUNNER', class_name: 'AtsRunnerContainer' },
    ],
    'Durable Object binding mismatch'
  );
  assert.deepEqual(
    config.migrations,
    [
      { tag: 'v1', new_classes: ['BrowserSessionDO'] },
      { tag: 'v2', new_sqlite_classes: ['AtsRunnerContainer'] },
    ],
    'global migration mismatch'
  );
  const workflows = config.workflows
    ?.map(({ binding, name, class_name }) => [binding, name, class_name])
    .sort(([left], [right]) => left.localeCompare(right));
  assert.deepEqual(workflows, REQUIRED_WORKFLOWS, 'Workflow inventory mismatch');
  requireQueueTopology(config.queues);
  assert.equal(config.env?.production, undefined, 'production must use the default environment');

  const preview = config.env?.preview;
  assert.equal(preview?.name, 'resume-preview', 'preview Worker name mismatch');
  assert.equal(preview?.vars?.ENVIRONMENT, 'preview', 'preview vars missing');
  assert.equal(preview?.assets?.directory, 'apps/portfolio/assets', 'preview assets mismatch');
  assert.deepEqual(preview?.routes, [], 'preview routes must explicitly override production');
  assert.deepEqual(
    preview?.triggers?.crons,
    [],
    'preview crons must explicitly override production'
  );
  for (const key of PREVIEW_FORBIDDEN_KEYS) {
    assert.equal(preview?.[key], undefined, `preview must not declare ${key}`);
  }

  return {
    production: {
      d1: config.d1_databases.map(({ binding }) => binding),
      kv: config.kv_namespaces.map(({ binding }) => binding),
      workflows: config.workflows.map(({ binding }) => binding),
      routes: config.routes,
      crons: config.triggers.crons,
      queues: config.queues,
    },
    preview: { name: preview.name, routes: preview.routes, crons: preview.triggers.crons },
  };
}
