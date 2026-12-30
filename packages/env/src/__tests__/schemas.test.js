import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { validateEnv, EnvValidationError } from '../parse.js';
import { portfolioEnvSchema } from '../schemas/portfolio.js';
import { jobDashboardEnvSchema } from '../schemas/job-dashboard.js';

describe('portfolioEnvSchema', () => {
  it('accepts an empty env (every key is optional today)', () => {
    const env = validateEnv(portfolioEnvSchema, {}, { appName: 'portfolio' });
    assert.equal(typeof env, 'object');
  });

  it('coerces RATE_LIMIT_RPM string to int', () => {
    const env = validateEnv(portfolioEnvSchema, { RATE_LIMIT_RPM: '60' });
    assert.equal(env.RATE_LIMIT_RPM, 60);
  });

  it('rejects bad LOKI_URL', () => {
    assert.throws(
      () => validateEnv(portfolioEnvSchema, { LOKI_URL: 'not a url' }),
      EnvValidationError
    );
  });

  it('rejects bad DEPLOY_ENV enum', () => {
    assert.throws(() => validateEnv(portfolioEnvSchema, { DEPLOY_ENV: 'qa' }), EnvValidationError);
  });
});

describe('jobDashboardEnvSchema', () => {
  it('rejects when ENCRYPTION_KEY is missing', () => {
    assert.throws(
      () => validateEnv(jobDashboardEnvSchema, {}, { appName: 'job-dashboard' }),
      (err) => {
        assert.ok(err instanceof EnvValidationError);
        assert.match(err.message, /ENCRYPTION_KEY/);
        return true;
      }
    );
  });

  it('accepts a minimal valid env', () => {
    const env = validateEnv(jobDashboardEnvSchema, { ENCRYPTION_KEY: 'k' });
    assert.equal(env.ENCRYPTION_KEY, 'k');
  });

  it('accepts ENABLE_TEST_AUTH_MOCK="1" or "true"', () => {
    const env1 = validateEnv(jobDashboardEnvSchema, {
      ENCRYPTION_KEY: 'k',
      ENABLE_TEST_AUTH_MOCK: '1',
    });
    assert.equal(env1.ENABLE_TEST_AUTH_MOCK, '1');
    const env2 = validateEnv(jobDashboardEnvSchema, {
      ENCRYPTION_KEY: 'k',
      ENABLE_TEST_AUTH_MOCK: 'true',
    });
    assert.equal(env2.ENABLE_TEST_AUTH_MOCK, 'true');
  });

  it('rejects ENABLE_TEST_AUTH_MOCK="yes"', () => {
    assert.throws(
      () =>
        validateEnv(jobDashboardEnvSchema, {
          ENCRYPTION_KEY: 'k',
          ENABLE_TEST_AUTH_MOCK: 'yes',
        }),
      EnvValidationError
    );
  });

  it('accepts valid LiteLLM gateway settings and rejects invalid LITELLM_BASE_URL', () => {
    const parsed = validateEnv(jobDashboardEnvSchema, {
      ENCRYPTION_KEY: 'k',
      LITELLM_BASE_URL: 'https://gateway.jclee.me/v1',
      LITELLM_API_KEY: 'sk-test-key',
      LITELLM_MODEL: 'gemini-helium',
      LITELLM_PRO_MODEL: 'gemini-helium',
      LITELLM_FALLBACK_MODELS: 'ais-helium,gemini-4-neon,ais-4-neon',
    });
    assert.equal(parsed.LITELLM_BASE_URL, 'https://gateway.jclee.me/v1');
    assert.equal(parsed.LITELLM_API_KEY, 'sk-test-key');
    assert.equal(parsed.LITELLM_MODEL, 'gemini-helium');
    assert.equal(parsed.LITELLM_PRO_MODEL, 'gemini-helium');
    assert.equal(parsed.LITELLM_FALLBACK_MODELS, 'ais-helium,gemini-4-neon,ais-4-neon');

    assert.throws(
      () =>
        validateEnv(jobDashboardEnvSchema, {
          ENCRYPTION_KEY: 'k',
          LITELLM_BASE_URL: 'not-a-url',
        }),
      EnvValidationError
    );

    const legacy = validateEnv(jobDashboardEnvSchema, {
      ENCRYPTION_KEY: 'k',
      CLIPROXY_BASE: 'https://cliproxy.jclee.me/v1',
      CLIPROXY_API_KEY: 'legacy-key',
    });
    assert.equal(legacy.CLIPROXY_BASE, 'https://cliproxy.jclee.me/v1');
    assert.equal(legacy.CLIPROXY_API_KEY, 'legacy-key');

    assert.throws(
      () =>
        validateEnv(jobDashboardEnvSchema, {
          ENCRYPTION_KEY: 'k',
          CLIPROXY_BASE: 'invalid-legacy-url',
        }),
      EnvValidationError
    );
  });

  it('accepts valid T3 defect webhook env vars and rejects invalid URL', () => {
    const parsed = validateEnv(jobDashboardEnvSchema, {
      ENCRYPTION_KEY: 'k',
      T3_DEFECT_WEBHOOK_URL: 'https://relay.t3.codes/v1/hooks/demo',
      T3_DEFECT_WEBHOOK_SECRET: 'hmac-secret',
    });
    assert.equal(parsed.T3_DEFECT_WEBHOOK_URL, 'https://relay.t3.codes/v1/hooks/demo');
    assert.equal(parsed.T3_DEFECT_WEBHOOK_SECRET, 'hmac-secret');

    assert.throws(
      () =>
        validateEnv(jobDashboardEnvSchema, {
          ENCRYPTION_KEY: 'k',
          T3_DEFECT_WEBHOOK_URL: 'not-a-url',
        }),
      EnvValidationError
    );
  });
});
