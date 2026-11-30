---
name: secrets-and-cloudflare-ops
description: >-
  Resolves 1Password secrets via the native Go SDK or CLI, inspects Wrangler
  Worker configuration, enforces Workers Builds production deployment policy, and
  operates local observability stacks. Use when injecting credentials, querying D1
  via Wrangler, running dry-run deploys, or checking monitoring configs.
---

# 1Password Secrets & Cloudflare Operations

Handles secret injection via 1Password (`homelab/resume`) and enforces safe
Cloudflare Workers and infrastructure operations rooted in `wrangler.jsonc`.

## 1Password Secret Injection

- Template: `.env.1password.example` -> local ignored `.env.1password`
  (`op://` references only; never write plaintext values to `.env` or git).
- Ensure `OP_SERVICE_ACCOUNT_TOKEN` is exported via login shell (`bash -lc`) for
  service-account runs:

  ```bash
  bash -lc 'npm run op:native:run -- --env-file ../../.env.1password --auth service-account -- <command>'
  ```

- Desktop prompt fallback and CLI fallback (`docs/guides/ONEPASSWORD_RESUME_SECRETS.md`):
  - `npm run op:native:run -- --auth desktop --account "<account>" --env-file ../../.env.1password -- <command>`
  - `npm run op:run -- --env-file ../../.env.1password -- <command>`
  - Seed item template: `npm run op:seed:resume`
- For `ADMIN_TOKEN` (not in `.env.1password`), scope it per command with
  `ADMIN_TOKEN="op://homelab/resume/ADMIN_TOKEN" op run -- <command>`.

## Wrangler & Deployment Policy

`wrangler.jsonc` is the sole runtime authority (`apps/portfolio/entry.js`, `ASSETS`,
`JOB_DB` D1 `job-dashboard-db`, 3 KV namespaces `SESSIONS` / `RATE_LIMIT_KV` /
`NONCE_KV`, `AI`, `MYBROWSER`, `BROWSER_SESSION` DO, 6 Workflows, 2 Queues/DLQs,
and crons `0 21 * * *` and `0 * * * *`). Preview leaves `routes: []` and
`crons: []`.

- **Production deploy**: Handled automatically by Cloudflare Workers Builds on
  merge to `master`. `npm run deploy` intentionally exits non-zero. Never use
  `deploy:wrangler:root` or local `terraform apply` against production.
- **Dry-run & live verification**:

  ```bash
  npm run deploy:wrangler:root:dry-run
  npm run verify:production
  npm run cli:verify
  ```

- **Local observability**: Reference monitoring Compose stack lives under
  `infrastructure/monitoring/`. Workers Logs is the primary production log store;
  Loki is opt-in and Elasticsearch is absent.
