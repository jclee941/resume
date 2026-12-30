import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  DEFAULT_T3_DEFECT_POLICY,
  T3_DEFECT_WEBHOOK_CONFIG_KEY,
  T3_DEFECT_WEBHOOK_EVENT,
  buildT3DefectPayload,
  dispatchDefectWebhook,
  dispatchOperatorDefectReport,
  getT3DefectWebhookStatus,
  inspectWebhookUrl,
  loadT3DefectWebhookConfig,
  parseT3DefectWebhookPolicy,
  postT3DefectWebhook,
  sanitizeDefectText,
  signT3DefectWebhookBody,
  validateT3DefectWebhookUrl,
} from '../index.js';
import { notifyResumeSyncOutcome } from '../../../workflows/resume-sync-notifications.js';
import { notifyHealthFailure } from '../../../workflows/health-check/notifications.js';
import dlqHandler from '../../../queues/notification-dlq-handler.js';
import { requiresAuth } from '../../auth.js';
import { validateCsrf } from '../../../middleware/csrf.js';

function createMockDb(policyValue = null) {
  const historyRows = [];
  return {
    historyRows,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes('FROM config WHERE key = ?')) {
                if (args[0] === T3_DEFECT_WEBHOOK_CONFIG_KEY && policyValue !== null) {
                  return {
                    value:
                      typeof policyValue === 'string' ? policyValue : JSON.stringify(policyValue),
                  };
                }
                return null;
              }
              return null;
            },
            async run() {
              if (sql.includes('INTO notification_history')) {
                historyRows.push(args);
              }
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
}

function createMockKv() {
  const store = new Map();
  return {
    store,
    async get(key) {
      return store.get(key) ?? null;
    },
    async put(key, value, opts) {
      store.set(key, { value, opts });
    },
  };
}

describe('t3-defect-webhook url validation', () => {
  it('accepts public HTTPS URLs and requires explicit allowLoopback for loopback hosts', () => {
    assert.equal(
      validateT3DefectWebhookUrl('https://relay.t3.codes/v1/hooks/test-hook'),
      'https://relay.t3.codes/v1/hooks/test-hook'
    );
    assert.equal(inspectWebhookUrl('http://127.0.0.1:8787/hook').issue, 'scheme');
    assert.equal(inspectWebhookUrl('https://127.0.0.1/hook').issue, 'private_host');
    assert.equal(inspectWebhookUrl('https://localhost/hook').issue, 'private_host');
    assert.equal(inspectWebhookUrl('https://[::1]/hook').issue, 'private_host');
    assert.equal(
      validateT3DefectWebhookUrl('http://127.0.0.1:8787/hook', { allowLoopback: true }),
      'http://127.0.0.1:8787/hook'
    );
    assert.equal(
      validateT3DefectWebhookUrl('http://localhost:3000/wh', { allowLoopback: true }),
      'http://localhost:3000/wh'
    );
  });

  it('blocks trailing-dot internal FQDNs, single-label hosts, and IPv4/IPv6 special ranges', () => {
    assert.equal(inspectWebhookUrl('').issue, 'blank');
    assert.equal(inspectWebhookUrl('https://relay.t3.codes/a\nb').issue, 'bad_char');
    assert.equal(inspectWebhookUrl('https://user:pass@relay.t3.codes/hook').issue, 'userinfo');
    assert.equal(inspectWebhookUrl('https://relay.t3.codes/hook#frag').issue, 'fragment');
    assert.equal(inspectWebhookUrl('https://relay.t3.codes/hook#').issue, 'trailing_hash');
    assert.equal(inspectWebhookUrl('http://relay.t3.codes/hook').issue, 'scheme');
    for (const blocked of [
      'https://169.254.169.254/latest',
      'https://10.0.0.1/hook',
      'https://224.0.0.1/hook',
      'https://198.18.0.1/hook',
      'https://192.0.0.1/hook',
      'https://metadata/hook',
      'https://metadata.google.internal./hook',
      'https://svc.internal./hook',
      'https://foo.local./hook',
      'https://foo.localhost./hook',
      'https://localhost./hook',
      'https://[::169.254.169.254]/hook',
      'https://[::10.0.0.1]/hook',
      'https://[::127.0.0.1]/hook',
      'https://[::ffff:0:169.254.169.254]/hook',
      'https://[64:ff9b::169.254.169.254]/hook',
      'https://[fec0::1]/hook',
      'https://[ff02::1]/hook',
      'https://[100::1]/hook',
      'https://[2002:a00:1::1]/hook',
    ]) {
      assert.equal(inspectWebhookUrl(blocked).issue, 'private_host', blocked);
    }
    assert.throws(() => validateT3DefectWebhookUrl('http://example.com/hook'), /https/);
  });
});

describe('t3-defect-webhook policy and payload sanitization', () => {
  it('defaults to Safe-OFF and rejects unknown keys or out-of-range settings', () => {
    assert.equal(DEFAULT_T3_DEFECT_POLICY.enabled, false);
    const parsed = parseT3DefectWebhookPolicy('');
    assert.equal(parsed.enabled, false);
    assert.throws(() => parseT3DefectWebhookPolicy({ enabled: true, extra: 1 }), /Unsupported/);
    assert.throws(() => parseT3DefectWebhookPolicy({ enabled: 'yes' }), /boolean/);
    assert.throws(() => parseT3DefectWebhookPolicy({ minSeverity: 'P9' }), /minSeverity/);
    assert.throws(() => parseT3DefectWebhookPolicy({ allowedScopes: ['unknown'] }), /scope/);
    assert.throws(() => parseT3DefectWebhookPolicy({ timeoutMs: 100 }), /timeoutMs/);
  });

  it('redacts tokens, secrets, multi-cookie/auth headers, emails, and KR phones without corrupting numeric IDs', () => {
    const cleaned = sanitizeDefectText(
      'Authorization: Basic dXNlcjpwYXNz Cookie: foo=1; PLAY_SESSION=supersecret123 ' +
        'Bearer eyJhbGciOiJIUzI1NiJ9.secret sk-1234567890abcdef ' +
        'ghp_1234567890abcdefghij123456 github_pat_1234567890abcdefghij123456 ' +
        'https://hooks.slack.com/services/T000/B000/XXXX https://u:p@example.com/a ' +
        'op://homelab/resume/TOKEN user@example.com 010-1234-5678 ' +
        'timestamp 1767058000 jobId 1012345678\nline2'
    );
    assert.doesNotMatch(
      cleaned,
      /dXNlcjpwYXNz|PLAY_SESSION|supersecret123|eyJhbGci|sk-1234567890|ghp_|github_pat_|hooks\.slack\.com|u:p@|op:\/\/|user@example|010-1234/
    );
    assert.match(cleaned, /\[redacted-header\]/);
    assert.match(cleaned, /\[redacted-slack-webhook\]/);
    assert.match(cleaned, /\[redacted-email\]/);
    assert.match(cleaned, /\[redacted-phone\]/);
    assert.match(cleaned, /timestamp 1767058000 jobId 1012345678/);
  });

  it('builds a canonical compact defect payload', () => {
    const payload = buildT3DefectPayload({
      scope: 'auto-apply',
      stage: 'slack-approval-submit',
      errorType: 'timeout',
      severity: 'P0',
      platform: 'JobKorea',
      workflowId: 'wf-123',
      observed: 'Browser timeout for user@example.com',
      evidence: { attempts: 3, dryRun: false, note: 'Bearer secret12345678' },
    });
    assert.equal(payload.schema_version, '1');
    assert.equal(payload.actionable, 'true');
    assert.equal(payload.defect_key, 'auto-apply:slack-approval-submit:timeout');
    assert.equal(
      payload.coalesce_key,
      'resume-defect:auto-apply:slack-approval-submit:timeout:jobkorea'
    );
    assert.equal(payload.platform, 'jobkorea');
    assert.equal(payload.findings.length, 1);
    assert.doesNotMatch(payload.findings[0].observed, /user@example\.com/);
    assert.equal(payload.evidence.note, 'Bearer [redacted]');
  });
});

describe('t3-defect-webhook signed HTTP client', () => {
  it('sends HMAC-SHA256 signed POST with redirect: manual', async () => {
    let captured = null;
    const payload = buildT3DefectPayload({
      eventId: 'def-unit-1',
      scope: 'auto-apply',
      stage: 'search-jobs',
      errorType: 'all-platforms-failed',
      observed: 'All search platforms failed',
    });
    const secret = 'test-hmac-secret-0123456789';
    const result = await postT3DefectWebhook({
      webhookUrl: 'https://relay.t3.codes/v1/hooks/demo',
      hmacSecret: secret,
      payload,
      fetchImpl: async (url, init) => {
        captured = { url, init };
        return new Response('{"ok":true}', { status: 202 });
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.statusCode, 202);
    assert.equal(captured.init.redirect, 'manual');
    assert.equal(captured.init.headers['X-T3-Event'], T3_DEFECT_WEBHOOK_EVENT);
    assert.equal(captured.init.headers['X-T3-Event-Id'], 'def-unit-1');
    const expectedSig = await signT3DefectWebhookBody(secret, captured.init.body);
    assert.equal(captured.init.headers['X-T3-Signature-256'], expectedSig);
  });

  it('blocks HTTP 3xx redirects and cancels response bodies to avoid Workers stalls', async () => {
    let cancelCount = 0;
    const payload = buildT3DefectPayload({ observed: 'redirect test' });
    const makeResponse = (status) => ({
      status,
      body: {
        async cancel() {
          cancelCount += 1;
        },
      },
    });

    const redir = await postT3DefectWebhook({
      webhookUrl: 'https://relay.t3.codes/v1/hooks/demo',
      hmacSecret: 'secret',
      payload,
      fetchImpl: async () => makeResponse(302),
    });
    assert.equal(redir.ok, false);
    assert.equal(redir.statusCode, 302);
    assert.equal(redir.error, 'redirect_blocked');

    const ok = await postT3DefectWebhook({
      webhookUrl: 'https://relay.t3.codes/v1/hooks/demo',
      hmacSecret: 'secret',
      payload,
      fetchImpl: async () => makeResponse(200),
    });
    assert.equal(ok.ok, true);
    assert.equal(cancelCount, 2);
  });
});

describe('t3-defect-webhook dispatch, cooldown, and operator reports', () => {
  it('stays fail-closed (Safe-OFF) when D1 policy is absent or disabled', async () => {
    const env = {
      JOB_DB: createMockDb(null),
      T3_DEFECT_WEBHOOK_URL: 'https://relay.t3.codes/v1/hooks/demo',
      T3_DEFECT_WEBHOOK_SECRET: 'secret',
    };
    const cfg = await loadT3DefectWebhookConfig(env);
    assert.equal(cfg.isActive, false);
    assert.equal(cfg.configured, true);
    assert.equal(cfg.reason, 'disabled');

    const status = await getT3DefectWebhookStatus(env);
    assert.deepEqual(status, {
      configured: true,
      enabled: false,
      ready: false,
      reason: 'disabled',
      policy: {
        allowedScopes: [...DEFAULT_T3_DEFECT_POLICY.allowedScopes],
        minSeverity: 'P1',
        cooldownSeconds: 1800,
        timeoutMs: 4000,
        maxFindings: 6,
      },
    });
    assert.equal(JSON.stringify(status).includes('relay.t3.codes'), false);
    assert.equal(JSON.stringify(status).includes('secret'), false);
  });

  it('enforces KV cooldown only after successful delivery and records audit history without secrets', async () => {
    const db = createMockDb({
      enabled: true,
      minSeverity: 'P1',
      cooldownSeconds: 600,
    });
    const kv = createMockKv();
    const env = {
      JOB_DB: db,
      RATE_LIMIT_KV: kv,
      T3_DEFECT_WEBHOOK_URL: 'https://relay.t3.codes/v1/hooks/demo',
      T3_DEFECT_WEBHOOK_SECRET: 'super-secret-value',
    };

    // Severity P2 is filtered when minSeverity is P1
    const filtered = await dispatchDefectWebhook(env, {
      scope: 'auto-apply',
      stage: 'apply-job',
      errorType: 'minor',
      severity: 'P2',
      observed: 'minor issue',
    });
    assert.equal(filtered.skipped, true);
    assert.equal(filtered.reason, 'severity_filtered');

    // Failed delivery (502) does NOT set cooldown
    let calls = 0;
    const failed = await dispatchDefectWebhook(
      env,
      {
        scope: 'auto-apply',
        stage: 'apply-job',
        errorType: 'timeout',
        severity: 'P1',
        observed: 'first attempt failed',
      },
      {
        fetchImpl: async () => {
          calls += 1;
          return new Response('bad gateway', { status: 502 });
        },
      }
    );
    assert.equal(failed.ok, false);
    assert.equal(kv.store.size, 0);

    // Retry succeeds and sets cooldown
    const ok = await dispatchDefectWebhook(
      env,
      {
        scope: 'auto-apply',
        stage: 'apply-job',
        errorType: 'timeout',
        severity: 'P1',
        observed: 'second attempt succeeded',
      },
      {
        fetchImpl: async () => {
          calls += 1;
          return new Response('ok', { status: 200 });
        },
      }
    );
    assert.equal(ok.ok, true);
    assert.equal(calls, 2);
    assert.equal(kv.store.size, 1);

    // Immediate duplicate hits cooldown
    const cooled = await dispatchDefectWebhook(
      env,
      {
        scope: 'auto-apply',
        stage: 'apply-job',
        errorType: 'timeout',
        severity: 'P1',
        observed: 'duplicate during cooldown',
      },
      {
        fetchImpl: async () => assert.fail('should not send during cooldown'),
      }
    );
    assert.equal(cooled.skipped, true);
    assert.equal(cooled.reason, 'cooldown_active');

    // Audit records never expose webhook URL or secret
    assert.equal(db.historyRows.length, 2);
    const serializedAudit = JSON.stringify(db.historyRows);
    assert.equal(serializedAudit.includes('relay.t3.codes'), false);
    assert.equal(serializedAudit.includes('super-secret-value'), false);
  });

  it('dispatches operator defect reports immediately with deterministic eventId and bypasses cooldown', async () => {
    const db = createMockDb({ enabled: true, minSeverity: 'P0', cooldownSeconds: 3600 });
    const kv = createMockKv();
    const env = {
      JOB_DB: db,
      RATE_LIMIT_KV: kv,
      T3_DEFECT_WEBHOOK_URL: 'https://relay.t3.codes/v1/hooks/demo',
      T3_DEFECT_WEBHOOK_SECRET: 'hmac-secret',
    };

    const blank = await dispatchOperatorDefectReport(env, { observed: '   ' });
    assert.equal(blank.status, 400);

    const badScope = await dispatchOperatorDefectReport(env, {
      observed: 'defect',
      scope: 'not-a-valid-scope',
    });
    assert.equal(badScope.status, 400);
    assert.equal(badScope.payload.code, 'INVALID_SCOPE');

    const badSeverity = await dispatchOperatorDefectReport(env, {
      observed: 'defect',
      severity: 'P9',
    });
    assert.equal(badSeverity.status, 400);
    assert.equal(badSeverity.payload.code, 'INVALID_SEVERITY');

    assert.equal(requiresAuth('/api/ops/defect-webhook/status'), true);
    assert.equal(requiresAuth('/api/ops/defect-reports'), true);
    const csrfMissing = validateCsrf(
      new Request('https://resume.jclee.me/job/api/ops/defect-reports', { method: 'POST' })
    );
    assert.equal(csrfMissing.ok, false);
    assert.equal(csrfMissing.status, 403);

    const receivedBodies = [];
    const fetchImpl = async (_url, init) => {
      receivedBodies.push(JSON.parse(init.body));
      return new Response('accepted', { status: 202 });
    };

    const first = await dispatchOperatorDefectReport(
      env,
      {
        scope: 'auto-apply',
        stage: 'manual-audit',
        errorType: 'observed-defect',
        severity: 'P2',
        observed: 'Operator noticed stale status breakdown',
        idempotencyKey: 'audit-2026-12-30-1',
      },
      { fetchImpl }
    );
    const second = await dispatchOperatorDefectReport(
      env,
      {
        scope: 'auto-apply',
        stage: 'manual-audit',
        errorType: 'observed-defect',
        severity: 'P2',
        observed: 'Operator noticed stale status breakdown',
        idempotencyKey: 'audit-2026-12-30-1',
      },
      { fetchImpl }
    );

    assert.equal(first.status, 200);
    assert.equal(first.payload.accepted, true);
    assert.equal(first.payload.eventId, second.payload.eventId);
    assert.match(first.payload.eventId, /^op-[0-9a-f]{16}$/);
    assert.equal(receivedBodies.length, 2);
    assert.equal(receivedBodies[0].source, 'operator_report');
  });

  it('returns 503 for operator defect reports when disabled', async () => {
    const env = { JOB_DB: createMockDb({ enabled: false }) };
    const result = await dispatchOperatorDefectReport(env, { observed: 'something broke' });
    assert.equal(result.status, 503);
    assert.equal(result.payload.code, 'DEFECT_WEBHOOK_UNAVAILABLE');
  });
});

describe('t3-defect-webhook upstream producer integration', () => {
  it('emits defect webhook on live resume-sync platform failure without breaking Slack path', async () => {
    const originalFetch = globalThis.fetch;
    const delivered = [];
    globalThis.fetch = async (url, init) => {
      if (String(url).startsWith('https://relay.t3.codes/')) {
        delivered.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
        return new Response('ok', { status: 200 });
      }
      return new Response('ok', { status: 200 });
    };
    try {
      const env = {
        JOB_DB: createMockDb({ enabled: true, cooldownSeconds: 0 }),
        T3_DEFECT_WEBHOOK_URL: 'https://relay.t3.codes/v1/hooks/demo',
        T3_DEFECT_WEBHOOK_SECRET: 'secret',
      };
      await notifyResumeSyncOutcome(env, {
        resumeId: 'master',
        dryRun: false,
        results: {
          wanted: { success: true },
          jobkorea: { success: false, error: 'editor save timed out' },
        },
      });
      assert.equal(delivered.length, 1);
      assert.equal(delivered[0].body.scope, 'resume-sync');
      assert.equal(delivered[0].body.platform, 'jobkorea');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('emits defect webhook on health-check failure', async () => {
    const originalFetch = globalThis.fetch;
    const delivered = [];
    globalThis.fetch = async (url, init) => {
      if (String(url).startsWith('https://relay.t3.codes/')) {
        delivered.push(JSON.parse(init.body));
      }
      return new Response('ok', { status: 200 });
    };
    try {
      const workflow = {
        env: {
          JOB_DB: createMockDb({ enabled: true, cooldownSeconds: 0 }),
          T3_DEFECT_WEBHOOK_URL: 'https://relay.t3.codes/v1/hooks/demo',
          T3_DEFECT_WEBHOOK_SECRET: 'secret',
        },
        getConsecutiveFailures: async () => 2,
      };
      await notifyHealthFailure(
        workflow,
        {
          services: [
            {
              url: 'https://resume.jclee.me/job/health',
              status_label: 'DOWN',
              latencyMs: 5000,
              healthy: false,
            },
          ],
          bindings: { d1: { healthy: true }, kv: { healthy: true } },
          overallHealth: 'unhealthy',
          hasBindingFailure: false,
          hasDown: true,
          hasDegraded: false,
        },
        '2026-12-30T01:00:00.000Z'
      );
      assert.equal(delivered.length, 1);
      assert.equal(delivered[0].scope, 'health-check');
      assert.equal(delivered[0].severity, 'P0');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('emits defect webhook when critical DLQ notification exhausts retries', async () => {
    const originalFetch = globalThis.fetch;
    const delivered = [];
    globalThis.fetch = async (url, init) => {
      if (String(url).startsWith('https://relay.t3.codes/')) {
        delivered.push(JSON.parse(init.body));
      }
      return new Response('ok', { status: 200 });
    };
    try {
      const env = {
        JOB_DB: createMockDb({ enabled: true, cooldownSeconds: 0 }),
        RATE_LIMIT_KV: createMockKv(),
        NOTIFICATION_QUEUE: { send: async () => {} },
        T3_DEFECT_WEBHOOK_URL: 'https://relay.t3.codes/v1/hooks/demo',
        T3_DEFECT_WEBHOOK_SECRET: 'secret',
      };
      let acked = false;
      await dlqHandler.queue(
        {
          queue: 'notifications-dlq',
          messages: [
            {
              id: 'msg-1',
              attempts: 5,
              body: {
                id: 'notif-1',
                type: 'approval',
                priority: 'critical',
                payload: {},
                lastError: 'Slack 503 persistent outage',
              },
              ack() {
                acked = true;
              },
            },
          ],
        },
        env
      );
      assert.equal(acked, true);
      assert.equal(delivered.length, 1);
      assert.equal(delivered[0].scope, 'queue-dlq');
      assert.equal(delivered[0].severity, 'P0');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
