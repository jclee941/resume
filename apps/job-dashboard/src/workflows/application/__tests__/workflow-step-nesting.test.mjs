import assert from 'node:assert/strict';
import test from 'node:test';

import { processApprovalGates } from '../approval-gates.js';
import { sendApprovalRequestNotification } from '../profile.js';
import { searchWorkflowJobs } from '../job-search-and-scoring.js';

/**
 * Step mock that mirrors Cloudflare Workflows: any step API invoked while a
 * step.do callback is executing throws, and a failing callback is retried up
 * to `options.retries.limit` times.
 */
function createStepMock() {
  let depth = 0;
  const calls = [];
  const guard = (api, name) => {
    if (depth > 0) throw new Error(`step.${api}('${name}') called inside a step.do callback`);
    calls.push({ api, name });
  };
  return {
    calls,
    async do(name, options, callback) {
      guard('do', name);
      const limit = options?.retries?.limit ?? 0;
      for (let attempt = 0; ; attempt++) {
        depth++;
        try {
          return await callback();
        } catch (error) {
          if (attempt >= limit) throw error;
        } finally {
          depth--;
        }
      }
    },
    async sleep(name) {
      guard('sleep', name);
    },
    async sleepUntil(name) {
      guard('sleepUntil', name);
    },
    async waitForEvent(name) {
      guard('waitForEvent', name);
    },
  };
}

function createApprovalContext({
  statuses = {},
  failCreateOnce = [],
  failNotifyOnce = [],
  existingRequests = [],
  appliedCompanies = [],
  priorFailures = {},
  priorFailedApprovals = [],
} = {}) {
  const created = [];
  const notifications = [];
  const updates = [];
  const pendingFailures = { create: new Set(failCreateOnce), notify: new Set(failNotifyOnce) };
  return {
    created,
    notifications,
    updates,
    env: {
      JOB_DB: {
        prepare: (query) => ({
          all: async () => ({
            results: /SELECT DISTINCT company/.test(query)
              ? appliedCompanies.map((company) => ({ company }))
              : [],
          }),
          bind: (...values) => ({
            all: async () => ({
              results: /JOIN approval_requests/.test(query)
                ? priorFailedApprovals.filter(
                    (row) => row.workflow_id !== values[0] && row.platform === values[1]
                  )
                : [],
            }),
            run: async () => {
              updates.push({ query, values });
              return { meta: { changes: 1 } };
            },
            first: async () => {
              if (/FROM application_workflows/.test(query)) {
                return { failures: priorFailures[values[1]] ?? 0 };
              }
              if (!/FROM approval_requests/.test(query)) return null;
              const [jobId, ownRequestId] = values;
              return (
                existingRequests.find(
                  (request) => request.job_id === jobId && request.id !== ownRequestId
                ) ?? null
              );
            },
          }),
        }),
      },
    },
    async createApprovalRequest(workflowId, job, status) {
      if (pendingFailures.create.delete(job.id)) throw new Error(`create failed for ${job.id}`);
      created.push({ jobId: job.id, status });
      return `approval-${workflowId}-${job.id}`;
    },
    async sendApprovalRequestNotification(_workflowId, requestId, job) {
      if (pendingFailures.notify.delete(job.id)) throw new Error(`notify failed for ${job.id}`);
      notifications.push({ requestId, jobId: job.id });
    },
    async getApprovalStatus(requestId) {
      return statuses[requestId] ?? 'pending';
    },
    async logWorkflowStep() {},
  };
}

const newWorkflow = () => ({
  id: 'wf-1',
  stats: { jobsApproved: 0, jobsRejected: 0 },
  steps: [],
});

const jobOf = (id, matchScore, company) => ({
  id,
  source: 'wanted',
  matchScore,
  position: 'SRE',
  ...(company ? { company } : {}),
});

test('approval gates never call a step API inside a step.do callback', async () => {
  const step = createStepMock();
  const ctx = createApprovalContext();
  const jobs = [jobOf('a', 80), jobOf('b', 65), jobOf('c', 40)];

  const { approvalResults } = await processApprovalGates(ctx, step, newWorkflow(), jobs, false, 90);

  assert.deepEqual(
    approvalResults.map((result) => result.status),
    ['approved', 'pending', 'rejected']
  );
});

test('three pending jobs produce exactly one sleep and one resolve step', async () => {
  const step = createStepMock();
  const ctx = createApprovalContext();
  const jobs = [jobOf('a', 60), jobOf('b', 65), jobOf('c', 74)];

  await processApprovalGates(ctx, step, newWorkflow(), jobs, false, 90);

  const sleeps = step.calls.filter((call) => call.api === 'sleep');
  const resolves = step.calls.filter((call) => call.name === 'resolve-approvals');
  assert.deepEqual(sleeps, [{ api: 'sleep', name: 'wait-approvals' }]);
  assert.equal(resolves.length, 1);
  const names = step.calls.map((call) => call.name);
  assert.ok(names.indexOf('wait-approvals') < names.indexOf('resolve-approvals'));
  assert.equal(names.indexOf('wait-approvals'), names.length - 2);
  assert.equal(ctx.notifications.length, 3);
});

test('each pending job is notified once even when its steps are retried', async () => {
  const step = createStepMock();
  const ctx = createApprovalContext({ failCreateOnce: ['a'], failNotifyOnce: ['b'] });
  const jobs = [jobOf('a', 62), jobOf('b', 66)];

  await processApprovalGates(ctx, step, newWorkflow(), jobs, false, 90);

  assert.deepEqual(ctx.notifications.map((n) => n.jobId).sort(), ['a', 'b']);
  assert.equal(step.calls.filter((call) => call.name === 'wait-approvals').length, 1);
});

test('resolve-approvals maps approved, rejected and pending decisions', async () => {
  const step = createStepMock();
  const ctx = createApprovalContext({
    statuses: { 'approval-wf-1-a': 'approved', 'approval-wf-1-b': 'rejected' },
  });
  const workflow = newWorkflow();
  const jobs = [jobOf('a', 61), jobOf('b', 70), jobOf('c', 74), jobOf('d', 80)];

  const { approvedJobs, approvalResults } = await processApprovalGates(
    ctx,
    step,
    workflow,
    jobs,
    false,
    90
  );

  assert.deepEqual(
    approvalResults.map((result) => result.status),
    ['human-approved', 'rejected', 'pending', 'approved']
  );
  assert.deepEqual(approvalResults[0].approvalMetadata.humanApproval, {
    status: 'approved',
    destination: 'wanted',
  });
  assert.equal(approvalResults[1].approvalMetadata.humanApproval, undefined);
  assert.deepEqual(
    approvedJobs.map((job) => job.id),
    ['a', 'd']
  );
  assert.equal(workflow.stats.jobsApproved, 2);
  assert.equal(workflow.stats.jobsRejected, 1);
  assert.equal(workflow.steps[0].step, 'approval-gate');
});

test('no sleep or resolve step when nothing is pending', async () => {
  const step = createStepMock();
  const ctx = createApprovalContext();
  const jobs = [jobOf('a', 80), jobOf('b', 30), jobOf('c', 95)];

  await processApprovalGates(ctx, step, newWorkflow(), jobs, true, 90);

  assert.equal(
    step.calls.some((call) => call.api === 'sleep' || call.name === 'resolve-approvals'),
    false
  );
  assert.equal(ctx.notifications.length, 0);
});

test('schedules top-level sleep and retry steps across repeated Slack 429s even when automation webhook succeeds', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const kvStore = new Map();
  let slackCalls = 0;
  let webhookCalls = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).includes('automation.example.com')) {
      webhookCalls += 1;
      return new Response('ok', { status: 200 });
    }
    slackCalls += 1;
    if (slackCalls === 1) {
      return new Response('ratelimited', { status: 429, headers: { 'Retry-After': '45' } });
    }
    if (slackCalls === 2) {
      return new Response('ratelimited', { status: 429, headers: { 'Retry-After': '5400' } });
    }
    return new Response('ok', { status: 200 });
  });

  const step = createStepMock();
  const sleepDurations = [];
  const baseSleep = step.sleep;
  step.sleep = async (name, duration) => {
    sleepDurations.push({ name, duration });
    return baseSleep(name);
  };

  const ctx = createApprovalContext();
  ctx.env = {
    ...ctx.env,
    SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/placeholder/test/webhook',
    AUTOMATION_WEBHOOK_URL: 'https://automation.example.com/hook',
    SESSIONS: {
      get: async (key, options) => {
        const raw = kvStore.get(key) ?? null;
        const wantsJson = options === 'json' || options?.type === 'json';
        return raw && wantsJson ? JSON.parse(raw) : raw;
      },
      put: async (key, value) => kvStore.set(key, value),
    },
  };
  ctx.sendApprovalRequestNotification = (workflowId, requestId, job, options) =>
    sendApprovalRequestNotification(ctx, workflowId, requestId, job, options);

  const jobs = [jobOf('rate-job', 65, 'ExampleCorp')];
  await processApprovalGates(ctx, step, newWorkflow(), jobs, false, 90);

  assert.equal(slackCalls, 3);
  assert.equal(webhookCalls, 1);
  assert.deepEqual(sleepDurations.slice(0, 2), [
    { name: 'approval-notify-wait-rate-job', duration: '45 seconds' },
    { name: 'approval-notify-wait-rate-job-2', duration: '5400 seconds' },
  ]);
  assert.ok(
    step.calls.some((call) => call.api === 'do' && call.name === 'approval-notify-retry-rate-job')
  );
  assert.ok(
    step.calls.some((call) => call.api === 'do' && call.name === 'approval-notify-retry-rate-job-2')
  );
});

test('sendApprovalRequestNotification throws when webhook-only channel fails with HTTP 503 instead of reporting not_configured', async (t) => {
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async () => new Response('Unavailable', { status: 503 }));

  const ctx = createApprovalContext();
  ctx.env = {
    ...ctx.env,
    AUTOMATION_WEBHOOK_URL: 'https://automation.example.com/hook',
    SESSIONS: {
      get: async (key) =>
        key === 'config:notification:preferences'
          ? { approval_required: { enabled: true, channels: ['webhook'] } }
          : null,
      put: async () => {},
    },
  };

  await assert.rejects(
    sendApprovalRequestNotification(ctx, 'wf-1', 'req-1', jobOf('wh-job', 65, 'ExampleCorp')),
    /Approval webhook delivery failed \(http_error\)/
  );
});

test('does not re-send delivered channel when step.do retries Slack 403 or Webhook 503 failure', async (t) => {
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'warn', () => {});
  const kvStore = new Map();
  let slackCalls = 0;
  let webhookCalls = 0;

  t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).includes('automation.example.com')) {
      webhookCalls += 1;
      return new Response('ok', { status: 200 });
    }
    slackCalls += 1;
    return new Response('Forbidden', { status: 403 });
  });

  const step1 = createStepMock();
  const ctx1 = createApprovalContext();
  ctx1.env = {
    ...ctx1.env,
    SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/placeholder/test/webhook',
    AUTOMATION_WEBHOOK_URL: 'https://automation.example.com/hook',
    SESSIONS: {
      get: async (key, options) => {
        const raw = kvStore.get(key) ?? null;
        const wantsJson = options === 'json' || options?.type === 'json';
        return raw && wantsJson ? JSON.parse(raw) : raw;
      },
      put: async (key, value) => kvStore.set(key, value),
    },
  };
  ctx1.sendApprovalRequestNotification = (workflowId, requestId, job, options) =>
    sendApprovalRequestNotification(ctx1, workflowId, requestId, job, options);

  await assert.rejects(
    processApprovalGates(
      ctx1,
      step1,
      newWorkflow(),
      [jobOf('err-job', 65, 'ExampleCorp')],
      false,
      90
    ),
    /Approval notification delivery failed \(http_error\)/
  );
  assert.equal(slackCalls, 3);
  assert.equal(webhookCalls, 1);

  slackCalls = 0;
  webhookCalls = 0;
  kvStore.clear();
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).includes('automation.example.com')) {
      webhookCalls += 1;
      return webhookCalls === 1
        ? new Response('Unavailable', { status: 503 })
        : new Response('ok', { status: 200 });
    }
    slackCalls += 1;
    return new Response('ok', { status: 200 });
  });

  const step2 = createStepMock();
  const ctx2 = createApprovalContext();
  ctx2.env = { ...ctx1.env };
  ctx2.sendApprovalRequestNotification = (workflowId, requestId, job, options) =>
    sendApprovalRequestNotification(ctx2, workflowId, requestId, job, options);

  await processApprovalGates(
    ctx2,
    step2,
    newWorkflow(),
    [jobOf('sym-job', 65, 'ExampleCorp')],
    false,
    90
  );
  assert.equal(slackCalls, 1);
  assert.equal(webhookCalls, 2);
});

test('sendApprovalRequestNotification honors D1 receipt even when active channels drop to 1 before new run', async (t) => {
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'warn', () => {});
  const receipts = new Map();
  let slackCalls = 0;
  let webhookCalls = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).includes('automation.example.com')) {
      webhookCalls += 1;
      return new Response('Unavailable', { status: 503 });
    }
    slackCalls += 1;
    return new Response('ok', { status: 200 });
  });

  const ctx = {
    env: {
      SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/placeholder/test/webhook',
      AUTOMATION_WEBHOOK_URL: 'https://automation.example.com/hook',
      SESSIONS: { get: async () => null, put: async () => {} },
      JOB_DB: {
        prepare: (sql) => ({
          bind: (...values) => ({
            first: async () =>
              sql.includes('FROM notification_history') ? (receipts.get(values[0]) ?? null) : null,
            run: async () => {
              if (sql.includes('INSERT INTO notification_history')) {
                receipts.set(values[0], { status: values[5] });
              }
              return { meta: { changes: 1 } };
            },
          }),
        }),
      },
    },
  };

  await assert.rejects(
    sendApprovalRequestNotification(
      ctx,
      'wf-1',
      'req-drop-1',
      jobOf('drop-job', 65, 'ExampleCorp')
    ),
    /Approval webhook delivery failed \(http_error\)/
  );
  assert.equal(slackCalls, 1);
  assert.equal(webhookCalls, 1);

  delete ctx.env.AUTOMATION_WEBHOOK_URL;
  const second = await sendApprovalRequestNotification(
    ctx,
    'wf-1',
    'req-drop-1',
    jobOf('drop-job', 65, 'ExampleCorp')
  );
  assert.deepEqual(second, { sent: true });
  assert.equal(slackCalls, 1);
});

test('retries transient D1 receipt write failure without re-sending Slack or webhook on step retry or fresh replay', async (t) => {
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'warn', () => {});
  const receipts = new Map();
  let receiptWriteAttempts = 0;
  let slackCalls = 0;
  let webhookCalls = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).includes('automation.example.com')) {
      webhookCalls += 1;
      return new Response('ok', { status: 200 });
    }
    slackCalls += 1;
    return new Response('ok', { status: 200 });
  });

  const step = createStepMock();
  const ctx = createApprovalContext();
  const basePrepare = ctx.env.JOB_DB.prepare;
  ctx.env = {
    ...ctx.env,
    SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/placeholder/test/webhook',
    AUTOMATION_WEBHOOK_URL: 'https://automation.example.com/hook',
    SESSIONS: { get: async () => null, put: async () => {} },
    JOB_DB: {
      prepare: (sql) => {
        if (!sql.includes('notification_history')) {
          return basePrepare(sql);
        }
        return {
          bind: (...values) => ({
            first: async () => receipts.get(values[0]) ?? null,
            run: async () => {
              receiptWriteAttempts += 1;
              if (receiptWriteAttempts === 1) {
                throw new Error('transient D1 write error');
              }
              receipts.set(values[0], { status: values[5] });
              return { meta: { changes: 1 } };
            },
          }),
        };
      },
    },
  };
  ctx.sendApprovalRequestNotification = (workflowId, requestId, job, options) =>
    sendApprovalRequestNotification(ctx, workflowId, requestId, job, options);

  await processApprovalGates(
    ctx,
    step,
    newWorkflow(),
    [jobOf('d1-retry-job', 65, 'ExampleCorp')],
    false,
    90
  );

  assert.equal(slackCalls, 1);
  assert.equal(webhookCalls, 1);
  assert.equal(receiptWriteAttempts, 3);
  assert.equal(
    receipts.get('approval-channel:approval-wf-1-d1-retry-job:slack')?.status,
    'success'
  );
  assert.equal(
    receipts.get('approval-channel:approval-wf-1-d1-retry-job:webhook')?.status,
    'success'
  );

  const replay = await sendApprovalRequestNotification(
    ctx,
    'wf-1',
    'approval-wf-1-d1-retry-job',
    jobOf('d1-retry-job', 65, 'ExampleCorp')
  );
  assert.deepEqual(replay, { sent: true });
  assert.equal(slackCalls, 1);
  assert.equal(webhookCalls, 1);
});

test('a pending request from another workflow skips the job without sleep or notification', async () => {
  const step = createStepMock();
  const ctx = createApprovalContext({
    existingRequests: [
      { id: 'approval-wf-0-a', job_id: 'a', workflow_id: 'wf-0', status: 'pending' },
    ],
  });
  const workflow = newWorkflow();

  const { approvedJobs, approvalResults } = await processApprovalGates(
    ctx,
    step,
    workflow,
    [jobOf('a', 65)],
    false,
    90
  );

  assert.deepEqual(
    approvalResults.map((result) => [result.status, result.requestId]),
    [['already-requested', 'approval-wf-0-a']]
  );
  assert.deepEqual(ctx.created, []);
  assert.deepEqual(ctx.notifications, []);
  assert.equal(
    step.calls.some((call) => call.api === 'sleep' || call.name === 'resolve-approvals'),
    false
  );
  assert.deepEqual(approvedJobs, []);
  assert.equal(workflow.stats.jobsAlreadyRequested, 1);
  assert.equal(workflow.stats.jobsApproved, 0);
  assert.equal(workflow.stats.jobsRejected, 0);
});

test('scored jobs already applied are counted in the gate step and approve nothing', async () => {
  const step = createStepMock();
  const ctx = createApprovalContext({ appliedCompanies: ['Acme', 'Globex'] });
  const workflow = newWorkflow();

  const { approvedJobs } = await processApprovalGates(
    ctx,
    step,
    workflow,
    [jobOf('a', 95, 'Acme'), jobOf('b', 95, 'Globex')],
    true,
    90
  );

  const gate = workflow.steps.find((entry) => entry.step === 'approval-gate');
  assert.equal(gate.alreadyApplied, 2);
  assert.equal(gate.approved, 0);
  assert.deepEqual(
    gate.approvalMetadata.map((entry) => entry.status),
    ['already-applied', 'already-applied']
  );
  assert.equal(workflow.stats.jobsAlreadyApplied, 2);
  assert.deepEqual(approvedJobs, []);
  assert.deepEqual(ctx.created, []);
});

test('a job whose submission failed in two earlier runs is skipped and counted', async () => {
  const step = createStepMock();
  const ctx = createApprovalContext({ priorFailures: { a: 2, b: 1 } });
  const workflow = newWorkflow();

  const { approvedJobs } = await processApprovalGates(
    ctx,
    step,
    workflow,
    [jobOf('a', 95), jobOf('b', 95)],
    true,
    90
  );

  const gate = workflow.steps.find((entry) => entry.step === 'approval-gate');
  assert.deepEqual(
    gate.approvalMetadata.map((entry) => entry.status),
    ['previously-failed', 'auto-approved']
  );
  assert.equal(gate.previouslyFailed, 1);
  assert.equal(workflow.stats.jobsPreviouslyFailed, 1);
  assert.deepEqual(
    approvedJobs.map((job) => job.id),
    ['b']
  );
  assert.deepEqual(ctx.created, [{ jobId: 'b', status: 'auto-approved' }]);
});

test('a reposted job from the same platform, company, and position is skipped after two prior run failures', async () => {
  const step = createStepMock();
  const ctx = createApprovalContext({
    priorFailedApprovals: [
      {
        workflow_id: 'wf-0',
        platform: 'jobkorea',
        company: '㈜가나다디지탈',
        job_title: '[인천] 보안 운영',
      },
      {
        workflow_id: 'wf-prev',
        platform: 'jobkorea',
        company: '(주) 가나다디지탈',
        job_title: '[인천]  보안 운영 ',
      },
      {
        workflow_id: 'wf-other-platform',
        platform: 'wanted',
        company: '라마다보안',
        job_title: '보안 엔지니어',
      },
    ],
  });
  const workflow = newWorkflow();
  const reposted = {
    id: 'jobkorea-new-id',
    source: 'jobkorea',
    company: '가나다디지탈',
    position: '[인천] 보안 운영',
    matchScore: 85,
  };
  const oneFailureOnly = {
    id: 'jobkorea-single-fail',
    source: 'jobkorea',
    company: '라마다보안',
    position: '보안 엔지니어',
    matchScore: 85,
  };

  const { approvedJobs } = await processApprovalGates(
    ctx,
    step,
    workflow,
    [reposted, oneFailureOnly],
    true,
    60
  );

  const gate = workflow.steps.find((entry) => entry.step === 'approval-gate');
  assert.deepEqual(
    gate.approvalMetadata.map((entry) => entry.status),
    ['previously-failed', 'auto-approved']
  );
  assert.equal(gate.previouslyFailed, 1);
  assert.equal(workflow.stats.jobsPreviouslyFailed, 1);
  assert.deepEqual(
    approvedJobs.map((job) => job.id),
    ['jobkorea-single-fail']
  );
});

test('a human-rejected earlier request keeps the job skipped', async () => {
  const step = createStepMock();
  const ctx = createApprovalContext({
    existingRequests: [
      { id: 'approval-wf-0-a', job_id: 'a', workflow_id: 'wf-0', status: 'rejected' },
    ],
  });
  const jobs = [jobOf('a', 95), jobOf('b', 65)];

  const { approvalResults } = await processApprovalGates(ctx, step, newWorkflow(), jobs, true, 90);

  assert.deepEqual(
    approvalResults.map((result) => result.status),
    ['already-requested', 'pending']
  );
  assert.deepEqual(ctx.created, [{ jobId: 'b', status: 'pending' }]);
  assert.deepEqual(
    ctx.notifications.map((n) => n.jobId),
    ['b']
  );
});

test('a retried gate is not skipped by its own earlier request', async () => {
  const step = createStepMock();
  const ctx = createApprovalContext({
    existingRequests: [
      { id: 'approval-wf-1-a', job_id: 'a', workflow_id: 'wf-1', status: 'pending' },
    ],
  });

  const { approvalResults } = await processApprovalGates(
    ctx,
    step,
    newWorkflow(),
    [jobOf('a', 65)],
    false,
    90
  );

  assert.equal(approvalResults[0].status, 'pending');
  assert.equal(ctx.notifications.length, 1);
});

test('the daily auto-approved run decides a job an earlier run left pending', async () => {
  const step = createStepMock();
  const ctx = createApprovalContext({
    existingRequests: [
      { id: 'approval-wf-0-a', job_id: 'a', workflow_id: 'wf-0', status: 'pending' },
    ],
  });
  const workflow = newWorkflow();

  const { approvedJobs, approvalResults } = await processApprovalGates(
    ctx,
    step,
    workflow,
    [jobOf('a', 62)],
    true,
    60
  );

  assert.deepEqual(
    approvalResults.map((result) => [result.status, result.requestId]),
    [['auto-approved', 'approval-wf-1-a']]
  );
  assert.deepEqual(ctx.created, [{ jobId: 'a', status: 'auto-approved' }]);
  assert.deepEqual(
    ctx.updates.map((update) => [/SET status = 'superseded'/.test(update.query), update.values]),
    [[true, ['a', 'approval-wf-1-a']]]
  );
  assert.deepEqual(
    approvedJobs.map((job) => job.id),
    ['a']
  );
  assert.equal(ctx.notifications.length, 0);
  assert.equal(
    step.calls.some((call) => call.api === 'sleep'),
    false
  );
});

test('a job at a company already applied to is skipped without an approval request', async () => {
  const step = createStepMock();
  const ctx = createApprovalContext({ appliedCompanies: ['Acme'] });

  const { approvedJobs, approvalResults } = await processApprovalGates(
    ctx,
    step,
    newWorkflow(),
    [jobOf('a', 80, ' Acme ')],
    true,
    60
  );

  assert.deepEqual(
    approvalResults.map((result) => result.status),
    ['already-applied']
  );
  assert.deepEqual(ctx.created, []);
  assert.deepEqual(approvedJobs, []);
});

test('only the first of two postings from one company is approved in a run', async () => {
  const step = createStepMock();
  const ctx = createApprovalContext();
  const jobs = [jobOf('a', 80, 'Acme'), jobOf('b', 70, 'acme'), jobOf('c', 65, 'Other')];

  const { approvedJobs, approvalResults } = await processApprovalGates(
    ctx,
    step,
    newWorkflow(),
    jobs,
    true,
    60
  );

  assert.deepEqual(
    approvalResults.map((result) => result.status),
    ['auto-approved', 'already-applied', 'auto-approved']
  );
  assert.deepEqual(
    approvedJobs.map((job) => job.id),
    ['a', 'c']
  );
  assert.deepEqual(
    ctx.created.map((request) => request.jobId),
    ['a', 'c']
  );
});

test('the approval limit counts only jobs this run approves, not ones already applied to', async () => {
  const step = createStepMock();
  const ctx = createApprovalContext({ appliedCompanies: ['Done Co'] });
  const jobs = [
    jobOf('a', 95, 'Done Co'),
    jobOf('b', 92, 'B Co'),
    jobOf('c', 91, 'C Co'),
    jobOf('d', 90, 'D Co'),
  ];

  const { approvedJobs, approvalResults } = await processApprovalGates(
    ctx,
    step,
    newWorkflow(),
    jobs,
    true,
    90,
    2
  );

  assert.deepEqual(
    approvalResults.map((result) => [result.job.id, result.status]),
    [
      ['a', 'already-applied'],
      ['b', 'auto-approved'],
      ['c', 'auto-approved'],
    ]
  );
  assert.deepEqual(
    ctx.created.map((request) => request.jobId),
    ['b', 'c']
  );
  assert.equal(approvedJobs.length, 2);
});

test('searchWorkflowJobs keeps a platform result within the Workflows step limit', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const step = createStepMock();
  const workflow = { id: 'wf-1', stats: {}, steps: [], errors: [] };
  const big = 'x'.repeat(400_000);
  const ctx = {
    async searchJobs() {
      return ['a', 'b', 'c'].map((id) => ({ id, description: big }));
    },
    async logWorkflowStep() {},
  };

  const jobs = await searchWorkflowJobs(ctx, step, workflow, ['wanted']);

  assert.deepEqual(
    jobs.map((job) => job.id),
    ['a', 'b']
  );
});

test('searchWorkflowJobs pauses between platforms outside the search steps', async () => {
  const step = createStepMock();
  const workflow = { id: 'wf-1', stats: {}, steps: [], errors: [] };
  const ctx = {
    async searchJobs(platform) {
      if (platform === 'broken') throw new Error('boom');
      return [{ id: `${platform}-1` }];
    },
    async logWorkflowStep() {},
  };

  const jobs = await searchWorkflowJobs(ctx, step, workflow, ['wanted', 'broken', 'jobkorea']);

  assert.deepEqual(jobs, [
    { id: 'wanted-1', source: 'wanted' },
    { id: 'jobkorea-1', source: 'jobkorea' },
  ]);
  assert.deepEqual(workflow.errors, [{ platform: 'broken', error: 'boom' }]);
  assert.equal(step.calls.filter((call) => call.api === 'sleep').length, 2);
  assert.equal(workflow.stats.jobsFound, 2);
});

test('searchWorkflowJobs retries a rejected search callback and keeps its recovered jobs', async () => {
  const step = createStepMock();
  const workflow = { id: 'wf-recovered', stats: {}, steps: [], errors: [] };
  let attempts = 0;
  const ctx = {
    async searchJobs() {
      if (++attempts === 1) throw new Error('transient 503');
      return [{ id: 'recovered' }];
    },
    async logWorkflowStep() {},
  };

  const jobs = await searchWorkflowJobs(ctx, step, workflow, ['wanted']);

  assert.deepEqual(jobs, [{ id: 'recovered', source: 'wanted' }]);
  assert.equal(attempts, 2);
  assert.deepEqual(workflow.errors, []);
  assert.equal(workflow.searchFailed, false);
});

for (const platforms of [
  ['broken', 'wanted'],
  ['broken', 'also-broken'],
]) {
  test(`searchWorkflowJobs exhausts retries and aggregates ${platforms.includes('wanted') ? 'partial' : 'all'} platform failures`, async (t) => {
    t.mock.method(console, 'error', () => {});
    const step = createStepMock();
    const workflow = { id: 'wf-exhausted', stats: {}, steps: [], errors: [] };
    const attempts = {};
    const logs = [];
    const ctx = {
      async searchJobs(platform) {
        attempts[platform] = (attempts[platform] || 0) + 1;
        if (platform !== 'wanted') throw new Error('persistent 503');
        return [{ id: 'available' }];
      },
      async logWorkflowStep(_id, _step, status, data) {
        logs.push({ status, ...data });
      },
    };
    const partial = platforms.includes('wanted');

    const jobs = await searchWorkflowJobs(ctx, step, workflow, platforms);

    assert.deepEqual(jobs, partial ? [{ id: 'available', source: 'wanted' }] : []);
    assert.deepEqual(
      attempts,
      partial ? { broken: 3, wanted: 1 } : { broken: 3, 'also-broken': 3 }
    );
    assert.deepEqual(
      workflow.errors,
      platforms
        .filter((platform) => platform !== 'wanted')
        .map((platform) => ({
          platform,
          error: 'persistent 503',
        }))
    );
    assert.equal(workflow.searchFailed, !partial);
    assert.deepEqual(logs, [
      {
        status: partial ? 'completed' : 'failed',
        count: partial ? 1 : 0,
        failedPlatforms: partial ? 1 : 2,
      },
    ]);
    assert.equal(step.calls.filter((call) => call.api === 'sleep').length, 1);
  });
}
