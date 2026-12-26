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

Collects open IT/security postings into D1 `job_search_results` and queues Slack notifications
on demand or via the hourly cron at `22`, `04`, and `10 UTC` (`07`, `13`, `19 KST`):

- **Public-sector (3)**: `alio` (`job.alio.go.kr`), `cleaneye` (`apis.data.go.kr` Open API
  `openApiEmployInfo` when `DATA_GO_KR_API_KEY` is configured; automatically enabled in cron when
  the key is present, overridable with `CLEANEYE_CRON_ENABLED`), `gojobs` (`gojobs.go.kr`)
- **Big-tech (5)**: `amazon`, `line`, `naver`, `daangn`, `kakao` (including Kakao affiliates)

---

## Remote MCP (`/job/mcp`)

Stateless Streamable HTTP MCP endpoint (`POST`-only, requiring
`Accept: application/json, text/event-stream` and
`Authorization: Bearer <ADMIN_TOKEN>`; CSRF exempt, no CORS headers). Exposes
**20 in-process tools** (**12 read**: `get_status`, `list_applications`,
`get_application`, `get_stats`, `get_report`, `get_auto_apply_status`,
`get_auto_apply_config`, `get_workflow_instance`, `list_profile_sync_history`,
`get_master_resume`, `list_content_files`, `get_content_file`; **8 write**:
`run_auto_apply`, `approve_application`, `reject_application`,
`update_application_status`, `start_resume_sync`, `start_job_crawl`,
`sync_application_history`, `refresh_platform_session`). See
[`docs/guides/MCP_SERVER.md`](../../docs/guides/MCP_SERVER.md).

---

## Scheduled Automation, Inbound Email & Foreign ATS Dry-Run

- **Cron Triggers** (defined in root [`wrangler.jsonc`](../../wrangler.jsonc) and
  dispatched by `src/handlers/scheduled/cron-router.js`):
  - `0 21 * * *` (`06:00 KST`): Refreshes Wanted session, syncs application
    history best-effort, and starts `ResumeSyncWorkflow`
    (`RESUME_SYNC_CRON_DRY_RUN: "false"` in root config), `CleanupWorkflow`, and
    conditional `ApplicationWorkflow`.
  - `0 * * * *` (hourly): Runs `HealthCheckWorkflow`, triggers Monday `00:00 UTC`
    `DailyReportWorkflow`, and runs public/big-tech job collection at `22`, `4`,
    and `10 UTC` (`07`, `13`, `19 KST`).
- **Inbound `email()` Handler** (`src/handlers/email/inbound-mail.js`): Processes
  emails routed to the dedicated JobKorea 2FA address, stores extracted codes in
  KV (`jobkorea:2fa:code`, 300 s TTL), and relays forwarding confirmations to Slack.
- **Foreign ATS Walkthrough**: Run `npm run foreign-apply:dry-run -- --ats-stub`
  from the repository root to exercise `greenhouse`, `lever`, and `ashby` stubs
  end-to-end in dry-run mode.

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
- **Slack notifications**: `SLACK_WEBHOOK_URL` or (`SLACK_BOT_TOKEN`, `SLACK_CHANNEL_ID`), plus optional `SLACK_SIGNING_SECRET`
- **Cleaneye Open API**: `DATA_GO_KR_API_KEY`
- **LiteLLM Gateway**: `LITELLM_API_KEY` (dedicated virtual key for `https://gateway.jclee.me/v1`)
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
