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
import { submitViaAtsContainer } from '../ats-container-submit.js';
import { submitApplication } from '../application-submitters.js';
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
});
