# Job Automation Dashboard Runtime

**Location**: `apps/job-dashboard/`

**Description**: Job automation dashboard UI, REST API, scheduled crons, public/big-tech job
collectors, 6 Workflows, Queues, `BrowserSessionDO`, and stateless remote MCP server (`/job/mcp`).
The module is imported directly in-process by `apps/portfolio/entry.js` (no Service Binding,
no standalone deployment — see [ADR 0009](../../docs/adr/0009-single-worker-consolidation.md)).

- **Wrangler config**: Root [`wrangler.jsonc`](../../wrangler.jsonc)
- **API contract**: [Canonical OpenAPI specification](../../packages/contracts/openapi.yaml)
- **Subtree guide**: [AGENTS.md](./AGENTS.md)

---

## Quick Start

### Prerequisites

- Node.js >= 22
- npm (workspace root)

### Local Development

```bash
# Install dependencies and build with synthetic fixtures (from repo root)
npm ci
CONTENT_SOURCE=fixtures npm run build

# Start merged Worker locally (portfolio + /job/*)
npm run dev
```

**Local Endpoints** (via root Worker dev server):

- Dashboard UI: <http://localhost:8787/job/>
- Dashboard Health: <http://localhost:8787/job/health>
- Dashboard API: <http://localhost:8787/job/api/...>
- Remote MCP: <http://localhost:8787/job/mcp>

### Production Deployment & Operations

Production deployments are owned by **Cloudflare Workers Builds** on push to `master`
using the root [`wrangler.jsonc`](../../wrangler.jsonc) (`WORKERS_CI=1`). Manual deploy
commands at root and workspace levels are intentionally disabled.

```bash
# Tail production logs for the merged Worker
npx wrangler tail --config wrangler.jsonc

# Check D1 migrations status on job-dashboard-db
npx wrangler d1 migrations list job-dashboard-db --config wrangler.jsonc --remote
```

---

## Platform Support & Collectors

### Career Platforms (Sync, History & Application)

| Platform       | Resume Sync | History Sync | Search / Apply | Notes                                                           |
| -------------- | :---------: | :----------: | :------------: | --------------------------------------------------------------- |
| **Wanted**     |     ✅      |      ✅      |       ✅       | API client + automatic KV session refresh (`withWantedSession`) |
| **Remember**   |     ✅      |      ✅      |       ✅       | Browser Rendering REST session + API                            |
| **JobKorea**   |     ✅      |      ✅      |       ⚠️       | Resume sync + browser session/history read; browser-gated apply |
| **SK Careers** |     ✅      |      ❌      |       ❌       | Live resume sync supported                                      |

### Public-Sector & Big-Tech Job Collectors (`POST /job/api/public-jobs/collect`)

Collects open IT/security postings into D1 `job_search_results` and queues Telegram notifications
on demand or via the hourly cron at `22`, `04`, and `10 UTC` (`07`, `13`, `19 KST`):

- **Public-sector (3)**: `alio` (`job.alio.go.kr`), `cleaneye` (`apis.data.go.kr` Open API
  `openApiEmployInfo` when `DATA_GO_KR_API_KEY` is configured; automatically enabled in cron when
  the key is present, overridable with `CLEANEYE_CRON_ENABLED`), `gojobs` (`gojobs.go.kr`)
- **Big-tech (5)**: `amazon`, `line`, `naver`, `daangn`, `kakao` (including Kakao affiliates)

---

## Remote MCP (`/job/mcp`)

Stateless Streamable HTTP MCP endpoint authenticated with `Authorization: Bearer <ADMIN_TOKEN>`
(CSRF exempt, no CORS headers). Exposes read tools (`get_status`, `list_applications`,
`get_master_resume`, etc.) and gated write tools (`start_resume_sync`, `run_auto_apply`,
`sync_application_history`, etc.). See [`docs/guides/MCP_SERVER.md`](../../docs/guides/MCP_SERVER.md).

---

## Bindings, Storage & Workflows

Declared in root [`wrangler.jsonc`](../../wrangler.jsonc):

- **D1 (`JOB_DB` -> `job-dashboard-db`)**: Managed by Wrangler migrations `0001`–`0008` in
  `apps/job-dashboard/migrations/` (including `applications`, `job_search_results`,
  `sync_logs`, `config`, and `content_files`). Apply on new environments with:

  ```bash
  npx wrangler d1 migrations apply job-dashboard-db --config wrangler.jsonc --remote
  ```

- **KV Namespaces**: `SESSIONS` (`auth:<platform>` AES-GCM encrypted sessions, sync backups,
  health probes), `RATE_LIMIT_KV` (`ratelimit:v2:...`, failed notifications), `NONCE_KV`
  (`webhook:nonce:...`). Authoritative key contract:
  [KV Ownership](../../docs/architecture/kv-ownership.md).
- **Durable Object**: `BROWSER_SESSION` (`BrowserSessionDO` in
  `src/durable-objects/browser-session-do.js`).
- **Queues**: `CRAWL_TASKS` (`crawl-tasks` / `crawl-tasks-dlq`) and `NOTIFICATION_QUEUE`
  (`notifications` / `notifications-dlq`).
- **Workflows (6)**: `JobCrawlingWorkflow`, `ApplicationWorkflow`, `ResumeSyncWorkflow`,
  `DailyReportWorkflow`, `HealthCheckWorkflow`, `CleanupWorkflow`.
- **Browser Rendering (`MYBROWSER`) & Workers AI (`AI`)**.

---

## Secrets Management

Never store secrets in `wrangler.jsonc` or git. Reference-only template:
[`.env.1password.example`](../../.env.1password.example); full instructions:
[`ONEPASSWORD_RESUME_SECRETS.md`](../../docs/guides/ONEPASSWORD_RESUME_SECRETS.md).

Core & optional Worker secrets (`npx wrangler secret put <NAME> --config wrangler.jsonc`):

- **Required runtime security**: `ENCRYPTION_KEY` (32-byte base64), `ADMIN_TOKEN`
- **Telegram notifications**: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`
- **Cleaneye Open API**: `DATA_GO_KR_API_KEY`
- **Platform credentials**: `WANTED_*`, `JOBKOREA_*`, `REMEMBER_*`, `SKCAREERS_*`
- **Optional webhook verification**: `WEBHOOK_SECRET`

---

## Request Security & Testing

- **Security stack**: IP rate limiting (`RATE_LIMIT_KV`), origin/CORS checks, double-submit
  CSRF cookie (`csrf_token` + `X-CSRF-Token` on authenticated mutations), and Bearer/session
  auth. See [`packages/contracts/openapi.yaml`](../../packages/contracts/openapi.yaml).
- **Run dashboard & unit suites** from repository root:

  ```bash
  npm run test:dashboard
  npm run test:jest
  npm run typecheck:strict
  ```
