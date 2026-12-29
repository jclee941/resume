import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { approveApplication } from '../../../services/notifications/application-actions.js';
import notificationConsumer from '../../../queues/notification-consumer.js';
import {
  buildIproyalProxy,
  sanitizeSessionSlug,
} from '../../../../containers/ats-runner/proxy-config.mjs';
import { prepareLeverPage } from '../../../../containers/ats-runner/adapters/lever.mjs';
import { prepareAshbyPage } from '../../../../containers/ats-runner/adapters/ashby.mjs';
import { prepareGreetingPage } from '../../../../containers/ats-runner/adapters/greeting.mjs';
import { registerAdminRoutes } from '../../../routes/admin.js';
import { requiresAuth } from '../../../services/auth.js';
import {
  checkAtsContainerHealth,
  inspectAtsFormViaContainer,
  submitViaAtsContainer,
} from '../ats-container-submit.js';
import { submitApplication } from '../application-submitters.js';
import { processApprovalGates } from '../approval-gates.js';
import { screenWorkflowJobsWithLlm } from '../job-search-and-scoring.js';
import { runApplicationWorkflow } from '../workflow-runner.js';
import { lifecycleContext, lifecycleStep } from './workflow-lifecycle-kit.mjs';

describe('slack-immediate discovery and immediate approval execution', () => {
  it('sends pending Slack approval cards without sleeping 24h or submitting during discovery', async () => {
    const notifications = [];
    const created = [];
    let sleepCalls = 0;
    const step = {
      ...lifecycleStep(),
      async sleep() {
        sleepCalls += 1;
      },
    };
    const { ctx, observed } = lifecycleContext({
      async getMatchingConfig() {
        return {
          skills: ['FortiGate', 'SIEM'],
          preferredCompanies: [],
          excludeCompanies: [],
          excludeTitleKeywords: [],
          excludeDegreeRequired: false,
          preferredLocations: ['서울'],
        };
      },
      async searchJobs() {
        return [
          {
            id: 'wanted-101',
            source: 'wanted',
            company: 'SecureCorp',
            position: '보안 엔지니어',
            location: '서울 강남구',
            description: 'FortiGate 및 Splunk SIEM 운영',
            sourceUrl: 'https://www.wanted.co.kr/wd/101',
          },
        ];
      },
      async createApprovalRequest(workflowId, job, status, matchScore, metadata) {
        const id = `approval-${workflowId}-${job.id}`;
        created.push({ id, status, matchScore, metadata });
        return id;
      },
      async sendApprovalRequestNotification(workflowId, requestId, job) {
        notifications.push({ workflowId, requestId, jobId: job.id });
        return { sent: true };
      },
    });

    const result = await runApplicationWorkflow(
      ctx,
      {
        instanceId: 'wf-disc-1',
        payload: {
          triggerType: 'cron-auto-apply',
          platforms: ['wanted'],
          minMatchScore: 10,
          dryRun: false,
          autoApprove: true,
          approvalMode: 'slack-immediate',
        },
      },
      step
    );

    assert.equal(result.success, true);
    assert.equal(result.pendingApprovalsSent, 1);
    assert.equal(observed.submissions, 0);
    assert.equal(sleepCalls, 0);
    assert.equal(created.length, 1);
    assert.equal(created[0].status, 'pending');
    assert.equal(created[0].metadata.sourceUrl, 'https://www.wanted.co.kr/wd/101');
    assert.equal(notifications.length, 1);
  });

  it('dispatches immediate APPLICATION_WORKFLOW on Slack approve and executes approved submission', async () => {
    const dispatched = [];
    const slackReplies = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('chat.postMessage')) {
        slackReplies.push(JSON.parse(init.body));
        return Response.json({ ok: true, ts: '111.222', channel: 'C123' });
      }
      return Response.json({ ok: true });
    };

    try {
      const approvalRow = {
        id: 'approval-disc-1',
        workflow_id: 'wf-disc-1',
        job_id: 'greenhouse-555',
        job_title: 'Security Engineer',
        company: 'Coupang',
        platform: 'greenhouse',
        match_score: 88,
        status: 'pending',
        reviewed_by: null,
        approval_metadata: JSON.stringify({
          approvalMode: 'slack-immediate',
          sourceUrl: 'https://boards.greenhouse.io/coupang/jobs/555',
          applicationUrl: 'https://boards.greenhouse.io/coupang/jobs/555',
          description: 'Firewall and SIEM security operations.',
        }),
      };
      const db = {
        prepare(sql) {
          return {
            bind(...args) {
              return {
                async run() {
                  if (sql.includes("SET status = 'executing'")) {
                    if (
                      approvalRow.status === 'approved' ||
                      (approvalRow.status === 'executing' && approvalRow.notes === args[2])
                    ) {
                      approvalRow.status = 'executing';
                      approvalRow.notes = args[0];
                      return { meta: { changes: 1 } };
                    }
                    return { meta: { changes: 0 } };
                  }
                  if (sql.includes('UPDATE approval_requests SET status = ?')) {
                    approvalRow.status = args[0];
                    return { meta: { changes: 1 } };
                  }
                  if (
                    sql.includes('UPDATE approval_requests') &&
                    approvalRow.status === 'pending'
                  ) {
                    approvalRow.status = args[0];
                    approvalRow.reviewed_by = 'slack';
                    return { meta: { changes: 1 } };
                  }
                  return { meta: { changes: 0 } };
                },
                async first() {
                  if (sql.includes('FROM approval_requests')) return { ...approvalRow };
                  return null;
                },
              };
            },
            all: async () => ({ results: [] }),
          };
        },
      };
      const actionResult = await approveApplication(
        {
          env: {
            JOB_DB: db,
            APPLICATION_WORKFLOW: {
              async create(opts) {
                dispatched.push(opts.params);
                return { id: 'wf-exec-1' };
              },
            },
          },
          rateLimiter: { checkLimit: async () => ({ allowed: true }), consume: async () => {} },
        },
        approvalRow.id,
        { messageTs: '170000.001', channelId: 'C123' }
      );

      assert.equal(actionResult.success, true);
      assert.equal(actionResult.dispatched, true);
      assert.equal(actionResult.workflowInstanceId, 'wf-exec-1');
      assert.equal(dispatched.length, 1);
      assert.equal(dispatched[0].triggerType, 'slack-approval');
      assert.equal(dispatched[0].explicitSubmit, true);
      assert.equal(dispatched[0].submitOptIn, true);
      assert.equal(dispatched[0].slackThreadTs, '170000.001');

      const submittedPlatforms = [];
      const { ctx, observed } = lifecycleContext({
        env: {
          JOB_DB: db,
          SESSIONS: { get: async () => null, put: async () => {} },
          ATS_RUNNER: {
            idFromName: (name) => name,
            get: () => ({ fetch: async () => Response.json({}) }),
          },
          SLACK_BOT_TOKEN: 'xoxb-test',
          SLACK_CHANNEL_ID: 'C123',
        },
        async submitApplication(params) {
          submittedPlatforms.push(params.platform);
          return {
            success: true,
            finalUrl: 'https://boards.greenhouse.io/coupang/jobs/555/confirm',
          };
        },
      });

      const runResult = await runApplicationWorkflow(
        ctx,
        { instanceId: 'wf-exec-1', payload: dispatched[0] },
        lifecycleStep()
      );
      assert.equal(runResult.success, true);
      assert.deepEqual(submittedPlatforms, ['greenhouse']);
      assert.equal(observed.records.length, 1);
      assert.equal(slackReplies.length, 1);
      assert.equal(slackReplies[0].thread_ts, '170000.001');
      assert.match(slackReplies[0].text, /자동지원 완료/);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('hands off with draft when ATS container detects a CAPTCHA and pools containers with bearer token', async () => {
    const calls = [];
    const seenAuth = [];
    const seenPoolIds = [];
    const seenSessionIds = [];
    const env = {
      ATS_RUNNER_TOKEN: 'secret-token-1',
      ATS_RUNNER: {
        idFromName: (name) => {
          seenPoolIds.push(name);
          return name;
        },
        get: () => ({
          async fetch(url, init) {
            calls.push(String(url));
            seenAuth.push(init?.headers?.Authorization);
            const body = JSON.parse(String(init?.body || '{}'));
            seenSessionIds.push(body.sessionId);
            return Response.json({
              ok: true,
              captchaDetected: true,
              captchaType: 'recaptcha',
              finalUrl: 'https://musinsa.career.greetinghr.com/ko/o/123',
            });
          },
        }),
      },
    };
    const result = await submitViaAtsContainer(
      { env },
      {
        platform: 'greeting',
        job: {
          id: 'greeting-123',
          sourceUrl: 'https://musinsa.career.greetinghr.com/ko/o/123',
        },
        coverLetter: '보안 인프라 운영 경험 초안',
        dryRun: false,
      }
    );
    assert.equal(result.success, false);
    assert.equal(result.requiresBrowserAutomation, true);
    assert.equal(result.networkWrite, false);
    assert.equal(result.coverLetter, '보안 인프라 운영 경험 초안');
    assert.match(result.error, /recaptcha/);
    assert.deepEqual(calls, ['http://container/ats/inspect-form']);
    assert.deepEqual(seenAuth, ['Bearer secret-token-1']);
    assert.match(seenPoolIds[0], /^ats-runner-[01]$/);
    assert.equal(seenSessionIds[0], 'greeting-greeting-123');
  });

  it('fails closed when ATS_RUNNER_TOKEN is missing', async () => {
    let called = false;
    const result = await submitViaAtsContainer(
      {
        env: {
          ATS_RUNNER: {
            idFromName: (name) => name,
            get: () => ({
              async fetch() {
                called = true;
                return Response.json({});
              },
            }),
          },
        },
      },
      {
        platform: 'greenhouse',
        job: { id: 'gh-1', sourceUrl: 'https://job-boards.greenhouse.io/example/jobs/1' },
        dryRun: false,
      }
    );
    assert.equal(called, false);
    assert.equal(result.success, false);
    assert.equal(result.requiresBrowserAutomation, true);
    assert.match(result.error, /ATS_RUNNER_TOKEN/);
  });

  it('never enables slack-immediate mode when dryRun is true even if env sets it', async () => {
    const created = [];
    const { ctx } = lifecycleContext({
      env: {
        AUTO_APPLY_APPROVAL_MODE: 'slack-immediate',
        JOB_DB: {
          prepare: () => ({
            all: async () => ({ results: [] }),
            bind: () => ({ first: async () => null }),
          }),
        },
      },
      async getMatchingConfig() {
        return {
          skills: ['FortiGate'],
          preferredCompanies: [],
          excludeCompanies: [],
          excludeTitleKeywords: [],
          excludeDegreeRequired: false,
          preferredLocations: ['서울'],
        };
      },
      async searchJobs() {
        return [
          {
            id: 'wanted-dry-1',
            source: 'wanted',
            company: 'DryCorp',
            position: '보안 엔지니어',
            location: '서울',
            description: 'FortiGate 방화벽 운영',
            sourceUrl: 'https://www.wanted.co.kr/wd/999',
          },
        ];
      },
      async createApprovalRequest(_wfId, _job, status, _score, metadata) {
        created.push({ status, metadata });
        return 'approval-dry-1';
      },
    });
    const result = await runApplicationWorkflow(
      ctx,
      {
        instanceId: 'wf-dry-1',
        payload: {
          triggerType: 'dashboard-auto-apply',
          platforms: ['wanted'],
          minMatchScore: 10,
          dryRun: true,
        },
      },
      lifecycleStep()
    );
    assert.equal(result.success, true);
    assert.equal(result.approvalMode, undefined);
    assert.equal(created.length, 1);
    assert.equal(created[0].metadata.approvalMode, undefined);
  });

  it('skips duplicate dispatch for legacy rows and rolls back D1 status when workflow creation fails', async () => {
    const legacyRow = {
      id: 'approval-legacy-1',
      workflow_id: 'wf-legacy-1',
      job_id: 'w-1',
      job_title: 'Security',
      company: 'Acme',
      platform: 'wanted',
      match_score: 70,
      status: 'pending',
      reviewed_by: null,
      approval_metadata: JSON.stringify({ approvalMode: 'legacy' }),
    };
    let createdCount = 0;
    const makeDb = (row) => ({
      prepare(sql) {
        return {
          bind(...args) {
            return {
              async run() {
                if (sql.includes("SET status = 'pending'")) {
                  row.status = 'pending';
                  row.reviewed_by = null;
                  return { meta: { changes: 1 } };
                }
                if (sql.includes('UPDATE approval_requests') && row.status === 'pending') {
                  row.status = args[0];
                  row.reviewed_by = 'slack';
                  return { meta: { changes: 1 } };
                }
                return { meta: { changes: 0 } };
              },
              async first() {
                if (sql.includes('FROM approval_requests')) return { ...row };
                return null;
              },
            };
          },
          all: async () => ({ results: [] }),
        };
      },
    });
    const legacyRes = await approveApplication(
      {
        env: {
          JOB_DB: makeDb(legacyRow),
          APPLICATION_WORKFLOW: {
            async create() {
              createdCount += 1;
              return { id: 'should-not-create' };
            },
          },
        },
        rateLimiter: { checkLimit: async () => ({ allowed: true }), consume: async () => {} },
      },
      legacyRow.id
    );
    assert.equal(legacyRes.success, true);
    assert.equal(legacyRes.dispatched, false);
    assert.equal(createdCount, 0);

    const immediateRow = {
      ...legacyRow,
      id: 'approval-imm-fail',
      status: 'pending',
      approval_metadata: JSON.stringify({ approvalMode: 'slack-immediate' }),
    };
    const failRes = await approveApplication(
      {
        env: {
          JOB_DB: makeDb(immediateRow),
          APPLICATION_WORKFLOW: {
            async create() {
              throw new Error('workflow create outage');
            },
          },
        },
        rateLimiter: { checkLimit: async () => ({ allowed: true }), consume: async () => {} },
      },
      immediateRow.id
    );
    assert.equal(failRes.success, false);
    assert.equal(immediateRow.status, 'pending');
    assert.equal(immediateRow.reviewed_by, null);
  });

  it('prevents concurrent double execution via atomic claim in runSlackApprovedSubmission', async () => {
    const row = {
      id: 'approval-claim-1',
      job_id: 'gh-99',
      job_title: 'Security Engineer',
      company: 'Acme',
      platform: 'greenhouse',
      match_score: 80,
      status: 'approved',
      reviewed_by: 'slack',
      notes: null,
      approval_metadata: JSON.stringify({
        approvalMode: 'slack-immediate',
        sourceUrl: 'https://job-boards.greenhouse.io/acme/jobs/99',
      }),
    };
    const db = {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              async first() {
                if (sql.includes('FROM approval_requests')) return { ...row };
                return null;
              },
              async run() {
                if (sql.includes("SET status = 'executing'")) {
                  if (
                    row.status === 'approved' ||
                    (row.status === 'executing' && row.notes === args[2])
                  ) {
                    row.status = 'executing';
                    row.notes = args[0];
                    return { meta: { changes: 1 } };
                  }
                  return { meta: { changes: 0 } };
                }
                if (sql.includes('UPDATE approval_requests SET status = ?')) {
                  row.status = args[0];
                  return { meta: { changes: 1 } };
                }
                return { meta: { changes: 0 } };
              },
            };
          },
          all: async () => ({ results: [] }),
        };
      },
    };
    let submits = 0;
    const { ctx } = lifecycleContext({
      env: {
        JOB_DB: db,
        ATS_RUNNER: {
          idFromName: (name) => name,
          get: () => ({ fetch: async () => Response.json({}) }),
        },
      },
      async submitApplication() {
        submits += 1;
        return { success: true };
      },
    });
    const first = await runApplicationWorkflow(
      ctx,
      {
        instanceId: 'wf-claim-a',
        payload: {
          triggerType: 'slack-approval',
          approvalId: row.id,
          dryRun: false,
          explicitSubmit: true,
          submitOptIn: true,
        },
      },
      lifecycleStep()
    );
    const second = await runApplicationWorkflow(
      ctx,
      {
        instanceId: 'wf-claim-b',
        payload: {
          triggerType: 'slack-approval',
          approvalId: row.id,
          dryRun: false,
          explicitSubmit: true,
          submitOptIn: true,
        },
      },
      lifecycleStep()
    );
    assert.equal(first.success, true);
    assert.equal(second.success, false);
    assert.equal(submits, 1);
  });

  it('persists failed receipt on partial approval delivery and backfills missing public-job receipt', async () => {
    const receipts = new Map();
    const db = {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              async first() {
                if (sql.includes('FROM notification_history')) {
                  const status = receipts.get(args[0]);
                  return status ? { status } : null;
                }
                return null;
              },
              async run() {
                if (sql.includes('INSERT INTO notification_history')) {
                  receipts.set(args[0], args[5]);
                }
                return { meta: { changes: 1 } };
              },
            };
          },
        };
      },
    };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      if (String(url).includes('chat.postMessage')) {
        return new Response('rate limit', { status: 500 });
      }
      return Response.json({ ok: true });
    };
    try {
      let retries = 0;
      const env = {
        JOB_DB: db,
        SESSIONS: {
          get: async () => null,
          put: async () => {},
        },
        SLACK_BOT_TOKEN: 'xoxb-test',
        SLACK_CHANNEL_ID: 'C123',
        SLACK_WEBHOOK_URL: 'https://hooks.slack.example/test',
      };
      await notificationConsumer.queue(
        {
          messages: [
            {
              id: 'm1',
              attempts: 1,
              body: {
                id: 'public-job:post-1',
                type: 'approval',
                priority: 'normal',
                payload: {
                  postingId: 'post-1',
                  requestId: 'req-1',
                  matchScore: 80,
                  job: { company: 'Acme', position: 'Sec', source: 'wanted' },
                },
              },
              ack() {},
              retry() {
                retries += 1;
              },
            },
          ],
        },
        env
      );
      assert.equal(receipts.get('public-job:post-1'), 'failed');
      assert.equal(retries, 1);

      // Now simulate all per-channel receipts present while public-job receipt is absent.
      receipts.delete('public-job:post-2');
      receipts.set('approval-channel:req-2:slack', 'success');
      receipts.set('approval-channel:req-2:webhook', 'success');
      let acked = false;
      await notificationConsumer.queue(
        {
          messages: [
            {
              id: 'm2',
              attempts: 1,
              body: {
                id: 'public-job:post-2',
                type: 'approval',
                priority: 'normal',
                payload: {
                  postingId: 'post-2',
                  requestId: 'req-2',
                  matchScore: 80,
                  job: { company: 'Acme', position: 'Sec', source: 'wanted' },
                },
              },
              ack() {
                acked = true;
              },
              retry() {},
            },
          ],
        },
        env
      );
      assert.equal(acked, true);
      assert.equal(receipts.get('public-job:post-2'), 'success');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('builds collision-free 8-char IPRoyal sessions, handles socks5, and returns undefined without creds', () => {
    assert.equal(
      buildIproyalProxy({ IPROYAL_PROXY_URL: 'http://geo.iproyal.com:12321' }, 'job-1'),
      undefined
    );
    const slugA = sanitizeSessionSlug('greenhouse-greenhouse-111');
    const slugB = sanitizeSessionSlug('greenhouse-greenhouse-222');
    assert.match(slugA, /^[a-f0-9]{8}$/);
    assert.notEqual(slugA, slugB);

    const socks = buildIproyalProxy(
      {
        IPROYAL_PROXY_URL: 'socks5://geo.iproyal.com:12321',
        IPROYAL_USERNAME: 'u',
        IPROYAL_PASSWORD: 'p_country-kr',
      },
      'job-3'
    );
    assert.equal(socks.server, 'socks5://geo.iproyal.com:12321');
    assert.match(socks.password, /^p_country-kr_session-[a-f0-9]{8}_lifetime-10m$/);
  });

  it('preserves query strings when Lever and Ashby adapters append apply paths', async () => {
    const visited = [];
    const page = {
      async goto(url) {
        visited.push(url);
      },
      async waitForTimeout() {},
      locator: () => ({ count: async () => 1 }),
    };
    await prepareLeverPage(page, 'https://jobs.lever.co/acme/1234?lever-source=LinkedIn');
    await prepareAshbyPage(page, 'https://jobs.ashbyhq.com/acme/5678?utm_source=gh#top');
    assert.equal(visited[0], 'https://jobs.lever.co/acme/1234/apply?lever-source=LinkedIn');
    assert.equal(visited[1], 'https://jobs.ashbyhq.com/acme/5678/application?utm_source=gh#top');
  });

  it('appends /apply on GreetingHR posting URLs while preserving query/hash and avoiding double-append or submit clicks', async () => {
    const visited = [];
    let clicked = 0;
    const page = {
      async goto(url) {
        visited.push(url);
      },
      url: () => visited[visited.length - 1] || '',
      async waitForSelector() {},
      async waitForTimeout() {},
      locator: () => ({
        count: async () => 1,
        first: () => ({
          count: async () => 1,
          click: async () => {
            clicked += 1;
          },
        }),
      }),
    };
    await prepareGreetingPage(
      page,
      'https://kurly.career.greetinghr.com/ko/o/249129?utm_source=test#top'
    );
    await prepareGreetingPage(
      page,
      'https://kurly.career.greetinghr.com/ko/o/249129/apply?utm_source=test'
    );
    assert.equal(
      visited[0],
      'https://kurly.career.greetinghr.com/ko/o/249129/apply?utm_source=test#top'
    );
    assert.equal(
      visited[1],
      'https://kurly.career.greetinghr.com/ko/o/249129/apply?utm_source=test'
    );
    assert.equal(clicked, 0);
  });

  it('returns handoff draft for unsupported public/bigtech portals instead of failing hard', async () => {
    const result = await submitApplication(
      { env: { SESSIONS: { get: async () => null, put: async () => {} } } },
      {
        platform: 'alio',
        jobId: 'alio-99',
        sourceUrl: 'https://job.alio.go.kr/recruitview.do?idx=99',
        coverLetter: '공공기관 보안 인프라 지원 초안',
      }
    );
    assert.equal(result.success, false);
    assert.equal(result.requiresBrowserAutomation, true);
    assert.equal(result.networkWrite, false);
    assert.equal(result.coverLetter, '공공기관 보안 인프라 지원 초안');
  });

  it('rejects disabled platforms and unreviewed approvals in slack-approval runs', async () => {
    for (const [label, row] of [
      [
        'disabled platform',
        {
          id: 'approval-saramin-1',
          job_id: 'saramin-1',
          job_title: 'Security Engineer',
          company: 'Example',
          platform: 'saramin',
          match_score: 80,
          status: 'approved',
          reviewed_by: 'slack',
          approval_metadata: '{}',
        },
      ],
      [
        'missing reviewer',
        {
          id: 'approval-unreviewed-1',
          job_id: 'wanted-2',
          job_title: 'Security Engineer',
          company: 'Example',
          platform: 'wanted',
          match_score: 80,
          status: 'approved',
          reviewed_by: null,
          approval_metadata: '{}',
        },
      ],
    ]) {
      const db = {
        prepare(sql) {
          return {
            bind() {
              return {
                async first() {
                  if (sql.includes('FROM approval_requests')) return row;
                  return null;
                },
              };
            },
            all: async () => ({ results: [] }),
          };
        },
      };
      const { ctx, observed } = lifecycleContext({ env: { JOB_DB: db } });
      const res = await runApplicationWorkflow(
        ctx,
        {
          instanceId: `wf-reject-${label}`,
          payload: {
            triggerType: 'slack-approval',
            approvalId: row.id,
            dryRun: false,
            explicitSubmit: true,
            submitOptIn: true,
          },
        },
        lifecycleStep()
      );
      assert.equal(res.success, false, label);
      assert.equal(observed.submissions, 0, label);
    }
  });

  it('requires admin auth for ATS diagnostic routes and reports container health', async () => {
    assert.equal(requiresAuth('/api/ats/health'), true);
    assert.equal(requiresAuth('/api/ats/inspect'), true);

    const unbound = await checkAtsContainerHealth({});
    assert.equal(unbound.ok, false);
    assert.equal(unbound.status, 'unbound');
    assert.equal(unbound.containerBound, false);

    const healthyNoToken = await checkAtsContainerHealth({
      ATS_RUNNER: {
        idFromName: (name) => name,
        get: () => ({
          async fetch(url, init) {
            assert.equal(String(url), 'http://container/healthz');
            assert.equal(init?.method, 'GET');
            return Response.json({ ok: true, proxyConfigured: true });
          },
        }),
      },
    });
    assert.equal(healthyNoToken.ok, true);
    assert.equal(healthyNoToken.status, 'healthy');
    assert.equal(healthyNoToken.proxyConfigured, true);
    assert.equal(healthyNoToken.tokenConfigured, false);
    assert.match(healthyNoToken.warning, /ATS_RUNNER_TOKEN/);

    const healthy = await checkAtsContainerHealth({
      ATS_RUNNER_TOKEN: 'tok-123',
      ATS_RUNNER: {
        idFromName: (name) => name,
        get: () => ({
          async fetch() {
            return Response.json({ ok: true, proxyConfigured: true });
          },
        }),
      },
    });
    assert.equal(healthy.ok, true);
    assert.equal(healthy.tokenConfigured, true);
    assert.equal(healthy.warning, undefined);
  });

  it('inspects ATS forms read-only with PII-redacted fillPlanSummary and validates inputs', async () => {
    const badPlatform = await inspectAtsFormViaContainer(
      {},
      { platform: 'wanted', url: 'https://www.wanted.co.kr/wd/1' }
    );
    assert.equal(badPlatform.status, 400);

    const badUrl = await inspectAtsFormViaContainer(
      {},
      { platform: 'greenhouse', url: 'http://job-boards.greenhouse.io/acme/jobs/1' }
    );
    assert.equal(badUrl.status, 400);

    const missingToken = await inspectAtsFormViaContainer(
      {
        ATS_RUNNER: {
          idFromName: (name) => name,
          get: () => ({ fetch: async () => Response.json({}) }),
        },
      },
      { platform: 'greenhouse', url: 'https://job-boards.greenhouse.io/acme/jobs/1' }
    );
    assert.equal(missingToken.status, 503);

    const secretEmail = 'candidate-secret@example.com';
    const secretPhone = '010-1234-5678';
    const originalFetch = globalThis.fetch;
    const containerPaths = [];
    globalThis.fetch = async () =>
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                answers: [
                  {
                    fieldId: 'email',
                    value: secretEmail,
                    confidence: 0.99,
                    reason: 'Matched verified email',
                  },
                  {
                    fieldId: 'phone',
                    value: secretPhone,
                    confidence: 0.98,
                    reason: 'Matched verified phone',
                  },
                ],
                unresolvedRequiredFields: [
                  {
                    fieldId: 'salary',
                    label: 'Expected Salary',
                    reason: `No salary configured for ${secretEmail}`,
                  },
                ],
                coverLetter: 'Verified network security operations experience.',
              }),
            },
          },
        ],
      });

    try {
      const inspected = await inspectAtsFormViaContainer(
        {
          ATS_RUNNER_TOKEN: 'tok-123',
          LITELLM_API_KEY: 'llm-key',
          JOB_DB: {
            prepare: () => ({
              bind: () => ({
                first: async () => ({
                  data: JSON.stringify({
                    personal: {
                      name: 'Test Candidate',
                      email: secretEmail,
                      phone: secretPhone,
                    },
                    summary: 'Network security engineer.',
                    skills: [{ name: 'Security', keywords: ['FortiGate'] }],
                  }),
                }),
              }),
            }),
          },
          ATS_RUNNER: {
            idFromName: (name) => name,
            get: () => ({
              async fetch(url) {
                containerPaths.push(String(url));
                return Response.json({
                  ok: true,
                  proxyUsed: true,
                  formSchema: {
                    pageTitle: 'Security Engineer',
                    finalUrl: 'https://job-boards.greenhouse.io/acme/jobs/1',
                    hasResumeUpload: true,
                    submitSelector: 'button[type="submit"]',
                    submitButtonText: 'Submit application',
                    fields: [
                      { fieldId: 'email', label: 'Email', type: 'email', required: true },
                      { fieldId: 'phone', label: 'Phone', type: 'tel', required: true },
                      { fieldId: 'salary', label: 'Expected Salary', type: 'text', required: true },
                    ],
                  },
                });
              },
            }),
          },
        },
        {
          platform: 'greenhouse',
          url: 'https://job-boards.greenhouse.io/acme/jobs/1',
          planFill: true,
        }
      );

      assert.equal(inspected.status, 200);
      assert.deepEqual(containerPaths, ['http://container/ats/inspect-form']);
      assert.equal(inspected.payload.readOnly, true);
      assert.equal(inspected.payload.networkWrite, false);
      assert.equal(inspected.payload.proxyUsed, true);
      assert.equal(inspected.payload.fieldCount, 3);
      assert.equal(inspected.payload.requiredFieldCount, 3);
      assert.equal(inspected.payload.submitButtonFound, true);
      assert.equal(inspected.payload.fillPlanSummary.canSubmitSafely, false);
      assert.equal(inspected.payload.fillPlanSummary.plannedAnswerCount, 2);
      assert.equal(inspected.payload.fillPlanSummary.unresolvedRequiredCount, 1);
      assert.equal(inspected.payload.fillPlanSummary.coverLetterChars > 0, true);
      const serialized = JSON.stringify(inspected.payload);
      assert.equal(serialized.includes(secretEmail), false);
      assert.equal(serialized.includes(secretPhone), false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('rejects blocked/off-allowlist URLs in Worker before starting container and avoids session collisions', async () => {
    let getCalls = 0;
    const baseEnv = {
      ATS_RUNNER_TOKEN: 'tok-123',
      ATS_RUNNER: {
        idFromName: (name) => name,
        get: () => {
          getCalls += 1;
          return { fetch: async () => Response.json({ ok: true, formSchema: { fields: [] } }) };
        },
      },
    };
    for (const [platform, url] of [
      ['greenhouse', 'https://127.0.0.1/jobs/1'],
      ['greenhouse', 'https://169.254.169.254/latest/meta-data/'],
      ['greenhouse', 'https://localhost/jobs/1'],
      ['greenhouse', 'https://evil.example.com/jobs/1'],
      ['greenhouse', 'https://jobs.lever.co/acme/1234'],
      ['greeting', 'https://job-boards.greenhouse.io/krafton/jobs/1'],
    ]) {
      const res = await inspectAtsFormViaContainer(baseEnv, { platform, url });
      assert.equal(res.status, 400, `${platform} ${url}`);
    }
    assert.equal(getCalls, 0);

    const seenSessionIds = [];
    const hashEnv = {
      ATS_RUNNER_TOKEN: 'tok-123',
      ATS_RUNNER: {
        idFromName: (name) => name,
        get: () => ({
          async fetch(_url, init) {
            const body = JSON.parse(String(init?.body || '{}'));
            seenSessionIds.push(body.sessionId);
            return Response.json({ ok: true, formSchema: { fields: [] } });
          },
        }),
      },
    };
    const r1 = await inspectAtsFormViaContainer(hashEnv, {
      platform: 'greenhouse',
      url: `https://job-boards.greenhouse.io/krafton/jobs/1234561?utm_source=${'a'.repeat(60)}`,
    });
    const r2 = await inspectAtsFormViaContainer(hashEnv, {
      platform: 'greenhouse',
      url: `https://job-boards.greenhouse.io/krafton/jobs/1234569?utm_source=${'a'.repeat(60)}`,
    });
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.match(seenSessionIds[0], /^inspect-greenhouse-[a-f0-9]{16}$/);
    assert.match(seenSessionIds[1], /^inspect-greenhouse-[a-f0-9]{16}$/);
    assert.notEqual(seenSessionIds[0], seenSessionIds[1]);

    const container400 = await inspectAtsFormViaContainer(
      {
        ATS_RUNNER_TOKEN: 'tok-123',
        ATS_RUNNER: {
          idFromName: (name) => name,
          get: () => ({
            fetch: async () =>
              Response.json({ ok: false, error: 'Invalid or disallowed URL' }, { status: 400 }),
          }),
        },
      },
      { platform: 'greenhouse', url: 'https://job-boards.greenhouse.io/krafton/jobs/123' }
    );
    assert.equal(container400.status, 400);

    for (const upstreamStatus of [401, 403, 404]) {
      const containerAuthErr = await inspectAtsFormViaContainer(
        {
          ATS_RUNNER_TOKEN: 'tok-123',
          ATS_RUNNER: {
            idFromName: (name) => name,
            get: () => ({
              fetch: async () =>
                Response.json({ ok: false, error: 'internal error' }, { status: upstreamStatus }),
            }),
          },
        },
        { platform: 'greenhouse', url: 'https://job-boards.greenhouse.io/krafton/jobs/123' }
      );
      assert.equal(containerAuthErr.status, 502, `expected 502 for container ${upstreamStatus}`);
    }
  });

  it('redacts Korean names, case-insensitive emails, normalized/+82 phones, Value snippets, untrusted fieldIds, and fillPlanError', async () => {
    const shortName = '홍길';
    const secretEmail = 'Candidate.Secret@Example.COM';
    const secretPhone = '010-1234-5678';
    const compactPhone = '01012345678';
    const intlPhone = ['+82', '10', '1234', '5678'].join('-');
    const originalFetch = globalThis.fetch;

    const makeInspectEnv = () => ({
      ATS_RUNNER_TOKEN: 'tok-123',
      LITELLM_API_KEY: 'llm-key',
      JOB_DB: {
        prepare: () => ({
          bind: () => ({
            first: async () => ({
              data: JSON.stringify({
                personal: {
                  name: shortName,
                  email: secretEmail,
                  phone: secretPhone,
                },
                summary: 'Security engineer.',
              }),
            }),
          }),
        }),
      },
      ATS_RUNNER: {
        idFromName: (name) => name,
        get: () => ({
          async fetch() {
            return Response.json({
              ok: true,
              proxyUsed: true,
              formSchema: {
                pageTitle: 'Security Engineer',
                fields: [{ fieldId: 'role', label: 'Role', type: 'select', required: true }],
              },
            });
          },
        }),
      },
    });

    globalThis.fetch = async () =>
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                answers: [],
                unresolvedRequiredFields: [
                  {
                    fieldId: `untrusted-${secretEmail}`,
                    label: `${shortName} (${intlPhone})`,
                    reason: `Value "sensitive-val" failed for ${secretEmail.toUpperCase()} / ${compactPhone} / ${intlPhone}`,
                  },
                ],
                coverLetter: 'ok',
              }),
            },
          },
        ],
      });

    try {
      const okRes = await inspectAtsFormViaContainer(makeInspectEnv(), {
        platform: 'greenhouse',
        url: 'https://job-boards.greenhouse.io/krafton/jobs/777',
        planFill: true,
      });
      assert.equal(okRes.status, 200);
      assert.equal(okRes.payload.fillPlanSummary.unresolvedRequiredFields[0].fieldId, 'unknown');
      const okText = JSON.stringify(okRes.payload.fillPlanSummary);
      assert.equal(okText.includes(shortName), false);
      assert.equal(okText.toLowerCase().includes(secretEmail.toLowerCase()), false);
      assert.equal(okText.includes(compactPhone), false);
      assert.equal(okText.includes(intlPhone), false);
      assert.equal(okText.includes('sensitive-val'), false);

      globalThis.fetch = async () => {
        throw new Error(
          `Unexpected token in JSON "raw-${shortName}-${secretEmail}-${compactPhone}-extra"`
        );
      };
      const errRes = await inspectAtsFormViaContainer(makeInspectEnv(), {
        platform: 'greenhouse',
        url: 'https://job-boards.greenhouse.io/krafton/jobs/778',
        planFill: true,
      });
      assert.equal(errRes.status, 200);
      const errText = String(errRes.payload.fillPlanError || '');
      assert.equal(errText.includes(shortName), false);
      assert.equal(errText.toLowerCase().includes(secretEmail.toLowerCase()), false);
      assert.equal(errText.includes(compactPhone), false);
      assert.equal(errText.includes('raw-'), false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('handles JSON null responses from container healthz and validates admin ATS route handlers', async () => {
    const nullOk = await checkAtsContainerHealth({
      ATS_RUNNER_TOKEN: 'tok-123',
      ATS_RUNNER: {
        idFromName: (name) => name,
        get: () => ({
          fetch: async () =>
            new Response('null', {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
        }),
      },
    });
    assert.equal(nullOk.status, 'degraded');
    assert.equal(nullOk.ok, false);

    const nullErr = await checkAtsContainerHealth({
      ATS_RUNNER_TOKEN: 'tok-123',
      ATS_RUNNER: {
        idFromName: (name) => name,
        get: () => ({
          fetch: async () =>
            new Response('null', {
              status: 500,
              headers: { 'Content-Type': 'application/json' },
            }),
        }),
      },
    });
    assert.equal(nullErr.status, 'error');
    assert.equal(nullErr.ok, false);

    const createRoutes = (env) => {
      const routes = new Map();
      registerAdminRoutes(
        {
          get: (p, h) => routes.set(`GET ${p}`, h),
          post: (p, h) => routes.set(`POST ${p}`, h),
          put: (p, h) => routes.set(`PUT ${p}`, h),
        },
        {
          env,
          diagnostics: { checkBindings: () => Response.json({ ok: true }) },
          log: { error: () => {} },
        }
      );
      return routes;
    };

    assert.equal((await createRoutes({}).get('GET /api/ats/health')()).status, 503);
    assert.equal(
      (
        await createRoutes({
          ATS_RUNNER_TOKEN: 'tok',
          ATS_RUNNER: {
            idFromName: (n) => n,
            get: () => ({ fetch: async () => Response.json({ ok: false }, { status: 500 }) }),
          },
        }).get('GET /api/ats/health')()
      ).status,
      502
    );
    assert.equal(
      (
        await createRoutes({
          ATS_RUNNER_TOKEN: 'tok',
          ATS_RUNNER: {
            idFromName: (n) => n,
            get: () => ({ fetch: async () => Response.json({ ok: true, proxyConfigured: true }) }),
          },
        }).get('GET /api/ats/health')()
      ).status,
      200
    );

    const inspectHandler = createRoutes({}).get('POST /api/ats/inspect');
    const invalidJson = await inspectHandler(
      new Request('https://resume.jclee.me/api/ats/inspect', { method: 'POST', body: '{bad' })
    );
    assert.equal(invalidJson.status, 400);
    assert.equal((await invalidJson.json()).code, 'INVALID_JSON');

    const arrayJson = await inspectHandler(
      new Request('https://resume.jclee.me/api/ats/inspect', { method: 'POST', body: '[]' })
    );
    assert.equal(arrayJson.status, 400);
    assert.equal((await arrayJson.json()).code, 'INVALID_JSON');

    const badPlanFill = await inspectHandler(
      new Request('https://resume.jclee.me/api/ats/inspect', {
        method: 'POST',
        body: JSON.stringify({
          platform: 'greenhouse',
          url: 'https://job-boards.greenhouse.io/krafton/jobs/1',
          planFill: 'yes',
        }),
      })
    );
    assert.equal(badPlanFill.status, 400);
    assert.equal((await badPlanFill.json()).code, 'INVALID_PLAN_FILL');
  });

  it('records truncated sampleError in llm-screen-jobs workflow logs when screening fails', async () => {
    const originalFetch = globalThis.fetch;
    const longDetail = `AuthenticationError: Bearer sk-secret-echo API Key = sk-test-key ${'x'.repeat(240)}`;
    globalThis.fetch = async () => new Response(longDetail, { status: 401 });

    try {
      const logged = [];
      const workflow = { id: 'wf-llm-err', steps: [] };
      const ctx = {
        env: { LITELLM_API_KEY: 'sk-test-key' },
        async logWorkflowStep(workflowId, stepName, status, data) {
          logged.push({ workflowId, stepName, status, data });
        },
      };
      const kept = await screenWorkflowJobsWithLlm(ctx, lifecycleStep(), workflow, [
        { id: 'job-1', company: 'Acme', position: 'Security Engineer', matchScore: 80 },
      ]);

      assert.equal(kept.length, 1);
      assert.equal(workflow.steps.length, 1);
      assert.equal(workflow.steps[0].failedCount, 1);
      assert.equal(typeof workflow.steps[0].sampleError, 'string');
      assert.equal(workflow.steps[0].sampleError.length, 200);
      assert.match(workflow.steps[0].sampleError, /LiteLLM request failed \(401\)/);
      assert.equal(workflow.steps[0].sampleError.includes('sk-test-key'), false);
      assert.equal(workflow.steps[0].sampleError.includes('sk-secret-echo'), false);
      assert.equal(logged.length, 1);
      assert.equal(logged[0].stepName, 'llm-screen-jobs');
      assert.equal(logged[0].data.sampleError, workflow.steps[0].sampleError);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('pre-filters already-applied and already-requested jobs before LLM screening and keeps unscreened tail out of slack-immediate', async () => {
    const screenedCompanies = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}'));
      const userPrompt = String(body.messages?.[1]?.content || '');
      const companyMatch = userPrompt.match(/Company:\s*(.+)/);
      const company = companyMatch ? companyMatch[1].trim() : 'unknown';
      screenedCompanies.push(company);
      const skip = company === 'NoiseCorp';
      return Response.json({
        model: 'gemini-flash-latest',
        choices: [
          {
            message: {
              content: JSON.stringify({
                fitScore: skip ? 25 : 88,
                recommendation: skip ? 'skip' : 'apply',
                summary: skip ? '부적합' : '보안 인프라 적합',
                reasons: skip ? [] : ['FortiGate'],
                concerns: [],
                tailoredAngle: '금융 보안 운영',
              }),
            },
          },
        ],
      });
    };

    try {
      const db = {
        prepare(sql) {
          const all = async () => {
            if (sql.includes('SELECT DISTINCT company FROM applications')) {
              return { results: [{ company: '(주)기지원기업' }] };
            }
            if (sql.includes('SELECT source, job_id FROM applications')) {
              return { results: [{ source: 'jobkorea', job_id: 'jobkorea-applied-1' }] };
            }
            if (sql.includes('SELECT job_id, status FROM approval_requests')) {
              return { results: [{ job_id: 'jobkorea-req-1', status: 'pending' }] };
            }
            return { results: [] };
          };
          return { all, bind: () => ({ all, first: async () => null }) };
        },
      };
      const workflow = { id: 'wf-prefilter', steps: [] };
      const ctx = {
        env: { LITELLM_API_KEY: 'sk-test', JOB_DB: db },
        async logWorkflowStep() {},
      };
      const scoredJobs = [
        {
          id: 'jobkorea-applied-1',
          source: 'jobkorea',
          company: 'AppliedById',
          position: 'Sec',
          matchScore: 95,
        },
        {
          id: 'jobkorea-applied-co',
          source: 'jobkorea',
          company: '㈜기지원기업',
          position: 'Sec',
          matchScore: 95,
        },
        {
          id: 'jobkorea-req-1',
          source: 'jobkorea',
          company: 'AlreadyAsked',
          position: 'Sec',
          matchScore: 95,
        },
        {
          id: 'wanted-noise',
          source: 'wanted',
          company: 'NoiseCorp',
          position: 'Full-Stack',
          matchScore: 92,
        },
        {
          id: 'wanted-fresh-1',
          source: 'wanted',
          company: 'FreshBank',
          position: 'Security Engineer',
          matchScore: 90,
        },
        {
          id: 'wanted-fresh-dup',
          source: 'wanted',
          company: '(주)FreshBank',
          position: 'SOC Analyst',
          matchScore: 89,
        },
        {
          id: 'wanted-tail',
          source: 'wanted',
          company: 'UnscreenedTail',
          position: 'Unknown',
          matchScore: 88,
        },
      ];

      const kept = await screenWorkflowJobsWithLlm(ctx, lifecycleStep(), workflow, scoredJobs, {
        approvalMode: 'slack-immediate',
        maxJobs: 2,
      });

      // Only the 2 fresh unique-company jobs were sent to Gemini (none of the 3 already-seen jobs).
      assert.deepEqual(screenedCompanies.sort(), ['FreshBank', 'NoiseCorp']);
      // NoiseCorp dropped as 'skip'; UnscreenedTail withheld because Gemini screened fresh candidates.
      assert.deepEqual(
        kept.map((job) => job.id),
        ['wanted-fresh-1']
      );
      assert.equal(kept[0].llmScreening?.recommendation, 'apply');
      assert.equal(workflow.steps[0].preFilteredCount, 3);
      assert.equal(workflow.steps[0].screenedCount, 2);
      assert.equal(workflow.steps[0].droppedCount, 1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('releases executing approval_requests to failed on crash and marks verification-rejected approved rows skipped', async () => {
    const slackReplies = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('chat.postMessage')) {
        slackReplies.push(JSON.parse(init.body));
        return Response.json({ ok: true, ts: '222.333', channel: 'C123' });
      }
      return Response.json({ ok: true });
    };

    try {
      const crashRow = {
        id: 'approval-crash-1',
        job_id: 'wanted-crash-1',
        job_title: 'Security Engineer',
        company: 'CrashCorp',
        platform: 'wanted',
        match_score: 85,
        status: 'approved',
        reviewed_by: 'slack',
        notes: null,
        approval_metadata: JSON.stringify({
          approvalMode: 'slack-immediate',
          sourceUrl: 'https://www.wanted.co.kr/wd/1',
        }),
      };
      const crashDb = {
        prepare(sql) {
          return {
            bind(...args) {
              return {
                async first() {
                  if (sql.includes('FROM approval_requests')) return { ...crashRow };
                  return null;
                },
                async run() {
                  if (sql.includes("SET status = 'executing'")) {
                    crashRow.status = 'executing';
                    crashRow.notes = args[0];
                    return { meta: { changes: 1 } };
                  }
                  if (sql.includes("SET status = 'failed'")) {
                    if (crashRow.status === 'executing' && crashRow.notes === args[1]) {
                      crashRow.status = 'failed';
                      return { meta: { changes: 1 } };
                    }
                  }
                  return { meta: { changes: 0 } };
                },
              };
            },
            all: async () => ({ results: [] }),
          };
        },
      };

      const { ctx: crashCtx } = lifecycleContext({
        env: {
          JOB_DB: crashDb,
          SESSIONS: { get: async () => null, put: async () => {} },
          SLACK_BOT_TOKEN: 'xoxb-test',
          SLACK_CHANNEL_ID: 'C123',
        },
        async submitApplication() {
          return { success: true };
        },
        async recordApplication() {
          throw new Error('D1 write failed mid-submission');
        },
      });

      await assert.rejects(
        () =>
          runApplicationWorkflow(
            crashCtx,
            {
              instanceId: 'wf-crash-1',
              payload: {
                triggerType: 'slack-approval',
                approvalId: crashRow.id,
                dryRun: false,
                explicitSubmit: true,
                submitOptIn: true,
                slackChannelId: 'C123',
                slackThreadTs: '170000.999',
              },
            },
            lifecycleStep()
          ),
        /D1 write failed mid-submission/
      );
      assert.equal(crashRow.status, 'failed');
      assert.equal(slackReplies.length, 1);
      assert.equal(slackReplies[0].thread_ts, '170000.999');
      assert.match(slackReplies[0].text, /오류 발생/);

      // Verification rejection on an approved row (already applied company) transitions to 'skipped'.
      const skipRow = {
        id: 'approval-skip-co',
        job_id: 'wanted-999',
        job_title: 'Security Engineer',
        company: 'AlreadyAppliedCorp',
        platform: 'wanted',
        match_score: 80,
        status: 'approved',
        reviewed_by: 'slack',
        notes: null,
        approval_metadata: '{}',
      };
      const skipDb = {
        prepare(sql) {
          return {
            bind(...args) {
              return {
                async first() {
                  if (sql.includes('FROM approval_requests')) return { ...skipRow };
                  return null;
                },
                async run() {
                  if (sql.includes("SET status = 'skipped'") && skipRow.status === 'approved') {
                    skipRow.status = 'skipped';
                    skipRow.notes = args[0];
                    return { meta: { changes: 1 } };
                  }
                  return { meta: { changes: 0 } };
                },
              };
            },
            all: async () => ({
              results: sql.includes('SELECT DISTINCT company')
                ? [{ company: 'AlreadyAppliedCorp' }]
                : [],
            }),
          };
        },
      };
      const { ctx: skipCtx } = lifecycleContext({ env: { JOB_DB: skipDb } });
      const skipRes = await runApplicationWorkflow(
        skipCtx,
        {
          instanceId: 'wf-skip-co',
          payload: {
            triggerType: 'slack-approval',
            approvalId: skipRow.id,
            dryRun: false,
            explicitSubmit: true,
            submitOptIn: true,
          },
        },
        lifecycleStep()
      );
      assert.equal(skipRes.success, false);
      assert.equal(skipRow.status, 'skipped');
      assert.match(String(skipRow.notes), /Already applied to company/);

      // Post-submission Slack failure keeps already-finalized 'completed' status intact (no downgrade to 'failed').
      const postSlackRow = {
        id: 'approval-post-slack-err',
        job_id: 'wanted-777',
        job_title: 'Security Engineer',
        company: 'PostSlackCorp',
        platform: 'wanted',
        match_score: 90,
        status: 'approved',
        reviewed_by: 'slack',
        notes: null,
        approval_metadata: JSON.stringify({
          approvalMode: 'slack-immediate',
          sourceUrl: 'https://www.wanted.co.kr/wd/777',
        }),
      };
      const postSlackDb = {
        prepare(sql) {
          return {
            bind(...args) {
              return {
                async first() {
                  if (sql.includes('FROM approval_requests')) return { ...postSlackRow };
                  return null;
                },
                async run() {
                  if (sql.includes("SET status = 'executing'")) {
                    postSlackRow.status = 'executing';
                    postSlackRow.notes = args[0];
                    return { meta: { changes: 1 } };
                  }
                  if (sql.includes('UPDATE approval_requests SET status = ?')) {
                    if (postSlackRow.status === 'executing' && postSlackRow.notes === args[2]) {
                      postSlackRow.status = args[0];
                      return { meta: { changes: 1 } };
                    }
                    return { meta: { changes: 0 } };
                  }
                  if (sql.includes("SET status = 'failed'")) {
                    if (postSlackRow.status === 'executing' && postSlackRow.notes === args[1]) {
                      postSlackRow.status = 'failed';
                      return { meta: { changes: 1 } };
                    }
                    return { meta: { changes: 0 } };
                  }
                  return { meta: { changes: 0 } };
                },
              };
            },
            all: async () => ({ results: [] }),
          };
        },
      };
      let postSlackCalls = 0;
      globalThis.fetch = async () => {
        postSlackCalls += 1;
        return new Response('channel_not_found', { status: 404 });
      };
      const { ctx: postSlackCtx } = lifecycleContext({
        env: {
          JOB_DB: postSlackDb,
          SESSIONS: { get: async () => null, put: async () => {} },
          SLACK_BOT_TOKEN: 'xoxb-test',
          SLACK_CHANNEL_ID: 'C123',
        },
        async submitApplication() {
          return { success: true };
        },
      });
      await assert.rejects(
        () =>
          runApplicationWorkflow(
            postSlackCtx,
            {
              instanceId: 'wf-post-slack-err',
              payload: {
                triggerType: 'slack-approval',
                approvalId: postSlackRow.id,
                dryRun: false,
                explicitSubmit: true,
                submitOptIn: true,
                slackChannelId: 'C123',
                slackThreadTs: '170000.888',
              },
            },
            lifecycleStep()
          ),
        /Slack thread notification failed/
      );
      // Status remains 'completed' and no contradictory error alert is posted.
      assert.equal(postSlackRow.status, 'completed');
      assert.equal(postSlackCalls, 3); // 1 initial + 2 workflow step retries; zero catch-block alerts

      // Replay-claimed 'executing' row that fails duplicate check transitions cleanly to 'skipped'.
      const replaySkipRow = {
        id: 'approval-replay-skip',
        job_id: 'wanted-888',
        job_title: 'Security Engineer',
        company: 'ReplayAppliedCorp',
        platform: 'wanted',
        match_score: 85,
        status: 'executing',
        reviewed_by: 'slack',
        notes: 'wf-replay-skip',
        approval_metadata: '{}',
      };
      const replaySkipDb = {
        prepare(sql) {
          return {
            bind(...args) {
              return {
                async first() {
                  if (sql.includes('FROM approval_requests')) return { ...replaySkipRow };
                  return null;
                },
                async run() {
                  if (
                    sql.includes("SET status = 'skipped'") &&
                    (replaySkipRow.status === 'approved' ||
                      (replaySkipRow.status === 'executing' && replaySkipRow.notes === args[2]))
                  ) {
                    replaySkipRow.status = 'skipped';
                    replaySkipRow.notes = args[0];
                    return { meta: { changes: 1 } };
                  }
                  return { meta: { changes: 0 } };
                },
              };
            },
            all: async () => ({
              results: sql.includes('SELECT DISTINCT company')
                ? [{ company: 'ReplayAppliedCorp' }]
                : [],
            }),
          };
        },
      };
      const { ctx: replaySkipCtx } = lifecycleContext({ env: { JOB_DB: replaySkipDb } });
      const replayRes = await runApplicationWorkflow(
        replaySkipCtx,
        {
          instanceId: 'wf-replay-skip',
          payload: {
            triggerType: 'slack-approval',
            approvalId: replaySkipRow.id,
            dryRun: false,
            explicitSubmit: true,
            submitOptIn: true,
          },
        },
        lifecycleStep()
      );
      assert.equal(replayRes.success, false);
      assert.equal(replaySkipRow.status, 'skipped');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('generates collision-free workflow IDs for long approval IDs sharing a 75-char prefix', async () => {
    const prefix = `approval-${'a'.repeat(40)}-ashby-company-role-segment-`;
    const idA = `${prefix}11111111-aaaa`;
    const idB = `${prefix}22222222-bbbb`;
    const createdIds = [];
    for (const id of [idA, idB]) {
      const row = {
        id,
        workflow_id: 'wf-long',
        job_id: id,
        job_title: 'Security Engineer',
        company: 'Acme',
        platform: 'ashby',
        match_score: 80,
        status: 'pending',
        approval_metadata: JSON.stringify({ approvalMode: 'slack-immediate' }),
      };
      const db = {
        prepare(sql) {
          return {
            bind() {
              return {
                async run() {
                  if (sql.includes('UPDATE approval_requests') && row.status === 'pending') {
                    row.status = 'approved';
                    return { meta: { changes: 1 } };
                  }
                  return { meta: { changes: 0 } };
                },
                async first() {
                  return { ...row };
                },
              };
            },
          };
        },
      };
      const res = await approveApplication(
        {
          env: {
            JOB_DB: db,
            APPLICATION_WORKFLOW: {
              async create(opts) {
                createdIds.push(opts.id);
                return { id: opts.id };
              },
            },
          },
          rateLimiter: { checkLimit: async () => ({ allowed: true }), consume: async () => {} },
        },
        id
      );
      assert.equal(res.success, true);
    }
    assert.equal(createdIds.length, 2);
    assert.notEqual(createdIds[0], createdIds[1]);
    assert.ok(createdIds[0].length <= 90);
    assert.ok(createdIds[1].length <= 90);
  });

  it('strips bloated posting descriptions from workflow step summaries while preserving them in approval_requests', async () => {
    const storedMetadata = [];
    const loggedDetails = [];
    const workflow = { id: 'wf-compact', stats: { jobsApproved: 0, jobsRejected: 0 }, steps: [] };
    const bigDescription = '보안 인프라 운영 상세 설명 '.repeat(150);
    const ctx = {
      env: {
        JOB_DB: {
          prepare: () => ({
            bind: () => ({ first: async () => null, all: async () => ({ results: [] }) }),
            all: async () => ({ results: [] }),
          }),
        },
      },
      async createApprovalRequest(_wfId, job, _status, _score, metadata) {
        storedMetadata.push(metadata);
        return `approval-wf-compact-${job.id}`;
      },
      async sendApprovalRequestNotification() {
        return { sent: true };
      },
      async getApprovalStatus() {
        return 'pending';
      },
      async logWorkflowStep(_wfId, _step, _status, details) {
        loggedDetails.push(details);
      },
    };

    await processApprovalGates(
      ctx,
      lifecycleStep(),
      workflow,
      [
        {
          id: 'wanted-big-1',
          source: 'wanted',
          company: 'BigCorp',
          position: 'Security Engineer',
          matchScore: 90,
          description: bigDescription,
        },
      ],
      false,
      75,
      10,
      { approvalMode: 'slack-immediate' }
    );

    assert.ok(storedMetadata[0].description.length > 1_000);
    assert.equal('description' in workflow.steps[0].approvalMetadata[0], false);
    assert.equal('description' in loggedDetails[0].approvalMetadata[0], false);
  });

  it('hands off before calling /ats/submit when a required resume file input has no PDF in content_files', async () => {
    const containerCalls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                answers: [{ fieldId: 'email', value: 'candidate@example.com', confidence: 1 }],
                unresolvedRequiredFields: [],
                coverLetter: '금융 보안 인프라 운영 경험을 바탕으로 지원합니다.',
              }),
            },
          },
        ],
      });

    try {
      const result = await submitViaAtsContainer(
        {
          env: {
            ATS_RUNNER_TOKEN: 'tok',
            LITELLM_API_KEY: 'llm-key',
            JOB_DB: {
              prepare(sql) {
                return {
                  bind() {
                    return {
                      async first() {
                        if (sql.includes('FROM resumes')) {
                          return {
                            data: JSON.stringify({
                              personal: { name: 'Candidate', email: 'candidate@example.com' },
                              summary: 'Security Engineer',
                            }),
                          };
                        }
                        return null;
                      },
                    };
                  },
                };
              },
            },
            ATS_RUNNER: {
              idFromName: (name) => name,
              get: () => ({
                async fetch(url) {
                  containerCalls.push(String(url));
                  return Response.json({
                    ok: true,
                    formSchema: {
                      finalUrl: 'https://job-boards.greenhouse.io/acme/jobs/5',
                      hasResumeUpload: true,
                      submitSelector: 'button[type="submit"]',
                      fields: [
                        { fieldId: 'email', label: 'Email', type: 'email', required: true },
                        { fieldId: 'resume', label: 'Resume', type: 'file', required: true },
                      ],
                    },
                  });
                },
              }),
            },
          },
        },
        {
          platform: 'greenhouse',
          job: { id: 'gh-5', sourceUrl: 'https://job-boards.greenhouse.io/acme/jobs/5' },
          dryRun: false,
        }
      );

      assert.equal(result.success, false);
      assert.equal(result.requiresBrowserAutomation, true);
      assert.equal(result.networkWrite, false);
      assert.match(String(result.error), /PDF/i);
      assert.deepEqual(containerCalls, ['http://container/ats/inspect-form']);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
