# Quick Start

This guide uses the repository's current workspace, synthetic fixture pack, and
self-hosting workflow. Node.js 22 or newer and npm are required.

## Contents

- [Prepare the working tree](#prepare-the-working-tree)
- [Local preview with fixtures](#local-preview-with-fixtures)
- [Self-hosting on your own Cloudflare account](#self-hosting-on-your-own-cloudflare-account)
- [Run checks](#run-checks)
- [Make a content change](#make-a-content-change)
- [Production deployment](#production-deployment)

## Prepare the working tree

```bash
npm ci
```

Portfolio and application content is owned by D1 `content_files` ([ADR 0011](../adr/0011-content-pack-in-d1.md)),
not tracked in git. Read the [Content Pack Guide](CONTENT_PACK.md) before editing
personal content. Local preview for contributors uses synthetic fixtures;
the repository owner pulls the live pack from D1 via `npm run content:pull`.

## Local preview with fixtures

```bash
CONTENT_SOURCE=fixtures npm run build
npm run dev
```

Open `http://localhost:8787` (KO `/`, EN `/en`, JA `/ja`) and
`http://localhost:8787/job/`. The build runs content ensure, data sync, and
Worker generation. Edit source files only; generated Worker output is not an
authoring target.

## Self-hosting on your own Cloudflare account

1. Fork the repository and create your Cloudflare resources:
   - One D1 database (`npx wrangler d1 create job-dashboard-db`)
   - Three KV namespaces (`SESSIONS`, `RATE_LIMIT_KV`, `NONCE_KV`)
   - Four Queues (`crawl-tasks`, `crawl-tasks-dlq`, `notifications`, `notifications-dlq`)
2. Update root [`wrangler.jsonc`](../../wrangler.jsonc) with your own `name`, `routes`,
   `d1_databases[0].database_id`, and `kv_namespaces[*].id` (keep `RESUME_SYNC_CRON_DRY_RUN`
   set to `"true"` until you want live platform writes).
3. Apply the D1 schema migrations (`0001`–`0008`) from
   `apps/job-dashboard/migrations/`:

   ```bash
   npx wrangler d1 migrations apply job-dashboard-db --config wrangler.jsonc --remote
   ```

4. Register required Worker secrets via `npx wrangler secret put <KEY> --config wrangler.jsonc`:
   - Required for dashboard/session auth: `ENCRYPTION_KEY`, `ADMIN_TOKEN`
   - Optional notifications: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`
   - Optional Cleaneye Open API (`openApiEmployInfo`): `DATA_GO_KR_API_KEY` (when set,
     the hourly public-jobs cron includes `cleaneye`; set `CLEANEYE_CRON_ENABLED=false` to disable)
   - Optional platform credentials (`WANTED_*`, `JOBKOREA_*`, `REMEMBER_*`, `SKCAREERS_*`)
5. Prepare your content pack (see `tests/fixtures/content-pack/`), upload it to D1
   with `npm run content:push`, and connect **Cloudflare Workers Builds** to run
   `npm run build` and `npx wrangler deploy --config wrangler.jsonc`.

## Run checks

```bash
npm run lint
npm run typecheck
npm run typecheck:strict
npm run validate:openapi
npm run verify:architecture-governance
npm test
```

The root `npm test` command runs the configured JavaScript, Python, and Go
suites. Playwright browser tests are separate:

```bash
npm run test:e2e
```

See the [Testing Guide](TESTING_GUIDE.md) for test owners and focused commands.

## Make a content change

Use the source and materialization procedure in the
[Content Pack Guide](CONTENT_PACK.md); do not edit generated Worker bundles or
fixtures by hand. Rebuild and preview locally before proposing a change.

## Production deployment

Production deployment is controlled by Cloudflare Workers Builds. A push to
`master` triggers that external build and deployment (`WORKERS_CI=1` pulls from D1
fail-closed). GitHub Actions validates changes but does not deploy them. See the
[deployment pipeline](../architecture/DEPLOYMENT_PIPELINE.md). The manual
`npm run deploy` command is intentionally disabled.
