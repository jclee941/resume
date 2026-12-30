/**
 * Env schema for the apps/job-dashboard Cloudflare Worker.
 *
 * Authoritative list of required + optional env vars. Boot fails (via
 * @resume/env's validateEnv) when a required value is missing.
 */

import { z } from 'zod';

export const jobDashboardEnvSchema = z.object({
  // ===== Required =====
  // Used to sign / decrypt session payloads. 32 raw bytes encoded as base64.
  ENCRYPTION_KEY: z.string().min(1, 'ENCRYPTION_KEY is required'),

  // ===== Optional logging =====
  LOKI_URL: z.string().url().optional(),
  LOKI_API_KEY: z.string().optional(),

  // ===== Optional Google OAuth (only required when /api/auth/login is in use) =====
  GOOGLE_OAUTH_CLIENT_ID: z.string().optional(),
  GOOGLE_OAUTH_CLIENT_SECRET: z.string().optional(),
  TEST_GOOGLE_ALLOWED_EMAILS: z.string().optional(),

  // ===== Optional webhook =====
  WEBHOOK_SECRET: z.string().optional(),
  T3_DEFECT_WEBHOOK_URL: z.string().url().optional(),
  T3_DEFECT_WEBHOOK_SECRET: z.string().min(1).optional(),

  // ===== Optional LiteLLM Gateway & Auto-Apply =====
  LITELLM_BASE_URL: z.string().url().optional(),
  LITELLM_API_KEY: z.string().optional(),
  LITELLM_MODEL: z.string().optional(),
  LITELLM_PRO_MODEL: z.string().optional(),
  LITELLM_FALLBACK_MODELS: z.string().optional(),
  // Legacy transition fallback aliases (to be removed once rollout completes).
  CLIPROXY_BASE: z.string().url().optional(),
  CLIPROXY_API_KEY: z.string().optional(),
  CLIPROXY_MODEL: z.string().optional(),
  CLIPROXY_PRO_MODEL: z.string().optional(),
  AUTO_APPLY_APPROVAL_MODE: z.enum(['slack-immediate', 'auto', 'legacy']).optional(),

  // ===== Optional IPRoyal residential proxy & ATS container auth =====
  IPROYAL_PROXY_URL: z.string().url().optional(),
  IPROYAL_USERNAME: z.string().optional(),
  IPROYAL_PASSWORD: z.string().optional(),
  ATS_RUNNER_TOKEN: z.string().optional(),

  // ===== Test-only bypass (refused unless explicitly set) =====
  ENABLE_TEST_AUTH_MOCK: z.enum(['1', 'true']).optional(),

  // ===== Bindings are object-typed; not validated here =====
});

/**
 * @typedef {z.infer<typeof jobDashboardEnvSchema>} JobDashboardEnv
 */
