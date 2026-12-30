import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { checkBindings, checkServices } from '../probes.js';
import { notifyHealthFailure, resolveHealthDefectSeverity } from '../notifications.js';
import { T3_DEFECT_WEBHOOK_CONFIG_KEY } from '../../../services/t3-defect-webhook/index.js';

function createMockDb(policyValue) {
  return {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes('FROM config WHERE key = ?')) {
                if (args[0] === T3_DEFECT_WEBHOOK_CONFIG_KEY) {
                  return { value: JSON.stringify(policyValue) };
                }
              }
              return null;
            },
            async run() {
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
}

describe('health-check probes', () => {
  it('cancels outbound response body after reading status', async () => {
    const originalFetch = globalThis.fetch;
    let cancelled = 0;
    globalThis.fetch = async () => ({
      status: 200,
      body: {
        async cancel() {
          cancelled += 1;
        },
      },
    });
    try {
      const results = await checkServices(['https://resume.jclee.me/health']);
      assert.equal(results.length, 1);
      assert.equal(results[0].healthy, true);
      assert.equal(results[0].status, 200);
      assert.equal(cancelled, 1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('ignores synchronous cancel() errors after capturing HTTP 200 status', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      status: 200,
      body: {
        cancel() {
          throw new Error('stream already locked');
        },
      },
    });
    try {
      const results = await checkServices(['https://resume.jclee.me/health']);
      assert.equal(results.length, 1);
      assert.equal(results[0].healthy, true);
      assert.equal(results[0].status, 200);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('probes D1 and KV bindings concurrently', async () => {
    let d1Started = false;
    let kvStarted = false;
    let resolveD1;
    let resolveKvPut;
    const env = {
      JOB_DB: {
        prepare: () => ({
          first: () => {
            d1Started = true;
            return new Promise((resolve) => {
              resolveD1 = () => resolve({ ok: 1 });
            });
          },
        }),
      },
      SESSIONS: {
        stored: null,
        put(_key, value) {
          kvStarted = true;
          this.stored = value;
          return new Promise((resolve) => {
            resolveKvPut = () => resolve();
          });
        },
        async get() {
          return this.stored;
        },
      },
    };

    const probePromise = checkBindings(env);
    await Promise.resolve();
    assert.equal(d1Started, true);
    assert.equal(kvStarted, true, 'KV binding probe must start in parallel with D1 probe');

    resolveD1();
    resolveKvPut();
    const result = await probePromise;
    assert.equal(result.d1.healthy, true);
    assert.equal(result.kv.healthy, true);
  });
});

describe('health-check defect severity classification', () => {
  const degradedEval = {
    services: [
      {
        url: 'https://resume.jclee.me/health',
        status_label: 'degraded',
        latencyMs: 2277,
        healthy: true,
      },
      {
        url: 'https://resume.jclee.me/job/health',
        status_label: 'degraded',
        latencyMs: 2164,
        healthy: true,
      },
    ],
    bindings: { d1: { healthy: true }, kv: { healthy: true } },
    overallHealth: 'degraded',
    hasBindingFailure: false,
    hasDown: false,
    hasDegraded: true,
  };

  it('classifies latency-only warnings as P2 and escalates sustained degradation to P1/P0', () => {
    assert.equal(resolveHealthDefectSeverity(degradedEval, 'warning'), 'P2');
    assert.equal(resolveHealthDefectSeverity(degradedEval, 'critical'), 'P1');
    assert.equal(resolveHealthDefectSeverity(degradedEval, 'emergency'), 'P0');
  });

  it('keeps availability outages (down endpoint or binding failure) at P1/P0', () => {
    const downEval = {
      ...degradedEval,
      overallHealth: 'critical',
      hasDown: true,
      hasDegraded: false,
    };
    const bindingEval = {
      ...degradedEval,
      overallHealth: 'critical',
      hasBindingFailure: true,
      hasDegraded: false,
    };
    assert.equal(resolveHealthDefectSeverity(downEval, 'warning'), 'P1');
    assert.equal(resolveHealthDefectSeverity(downEval, 'critical'), 'P0');
    assert.equal(resolveHealthDefectSeverity(bindingEval, 'warning'), 'P1');
    assert.equal(resolveHealthDefectSeverity(bindingEval, 'emergency'), 'P0');
  });

  it('fails closed to P1/P0 when hasDown or hasBindingFailure flags are omitted', () => {
    assert.equal(
      resolveHealthDefectSeverity(
        {
          overallHealth: 'degraded',
          services: [{ url: 'https://resume.jclee.me/health', healthy: false, latencyMs: 5000 }],
          bindings: { d1: { healthy: true }, kv: { healthy: true } },
        },
        'warning'
      ),
      'P1'
    );
    assert.equal(
      resolveHealthDefectSeverity(
        {
          overallHealth: 'degraded',
          services: [{ url: 'https://resume.jclee.me/health', healthy: true, latencyMs: 2500 }],
          bindings: { d1: { healthy: false }, kv: { healthy: true } },
        },
        'warning'
      ),
      'P1'
    );
    assert.equal(resolveHealthDefectSeverity({ overallHealth: 'degraded' }, 'warning'), 'P1');
    assert.equal(
      resolveHealthDefectSeverity(
        {
          overallHealth: 'degraded',
          services: [{ url: 'https://resume.jclee.me/health', healthy: true, latencyMs: 2500 }],
          bindings: { d1: { healthy: true }, kv: { healthy: true } },
        },
        'warning'
      ),
      'P2'
    );
  });

  it('ignores non-finite latencyMs when computing max_latency_ms evidence', async () => {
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
        JOB_DB: createMockDb({ enabled: true, minSeverity: 'P1', cooldownSeconds: 0 }),
        T3_DEFECT_WEBHOOK_URL: 'https://relay.t3.codes/v1/hooks/demo',
        T3_DEFECT_WEBHOOK_SECRET: 'secret',
      };
      await notifyHealthFailure(
        { env, getConsecutiveFailures: async () => 2 },
        {
          ...degradedEval,
          services: [
            {
              url: 'https://resume.jclee.me/health',
              status_label: 'degraded',
              latencyMs: Number.POSITIVE_INFINITY,
              healthy: true,
            },
            {
              url: 'https://resume.jclee.me/job/health',
              status_label: 'degraded',
              latencyMs: 2164,
              healthy: true,
            },
          ],
        },
        '2026-12-30T11:01:00.000Z'
      );
      assert.equal(delivered.length, 1);
      assert.equal(delivered[0].evidence.max_latency_ms, 2164);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('filters single-run latency-only degradation under minSeverity=P1 while delivering sustained 3-run degradation with latency evidence', async () => {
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
        JOB_DB: createMockDb({ enabled: true, minSeverity: 'P1', cooldownSeconds: 0 }),
        T3_DEFECT_WEBHOOK_URL: 'https://relay.t3.codes/v1/hooks/demo',
        T3_DEFECT_WEBHOOK_SECRET: 'secret',
      };

      // Consecutive=1 latency-only warning -> P2 -> filtered out by minSeverity=P1
      await notifyHealthFailure(
        { env, getConsecutiveFailures: async () => 0 },
        degradedEval,
        '2026-12-30T09:01:00.000Z'
      );
      assert.equal(delivered.length, 0);

      // Consecutive=3 sustained latency degradation -> critical -> P1 -> delivered with latency evidence
      await notifyHealthFailure(
        { env, getConsecutiveFailures: async () => 2 },
        degradedEval,
        '2026-12-30T11:01:00.000Z'
      );
      assert.equal(delivered.length, 1);
      assert.equal(delivered[0].severity, 'P1');
      assert.match(delivered[0].findings[0].observed, /2277ms/);
      assert.equal(delivered[0].evidence.max_latency_ms, 2277);
      assert.equal(delivered[0].evidence.affected_count, 2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
