# Architecture

Personal resume management system with multi-format output. Layer-based npm
workspaces monorepo hosting deployable services and shared packages. Serves a
multilingual (KO/EN/JA) portfolio and automates Korean job platform workflows.

## Contents

- [Overview](#overview)
- [Tech Stack](#tech-stack)
- [System Architecture](#system-architecture)
- [Directory Structure](#directory-structure)
- [Data Flow](#data-flow)
- [Deployment](#deployment)
- [Storage Bindings](#storage-bindings)
- [Workspaces](#workspaces)
- [Key Design Decisions](#key-design-decisions)
- [Related Documentation](#related-documentation)

## Overview

The resume monorepo is a personal portfolio and job automation system built on
Cloudflare Workers edge computing. One Worker serves two applications: a
multilingual (KO/EN/JA) portfolio and the job dashboard API, whose automation
runs on Cron Triggers, Workflows, Queues, Durable Objects, Browser Rendering, D1,
and KV. The system uses npm workspaces for package management and follows a
layered architecture where `apps/` contains deployables and `packages/`
contains shared libraries.

## Tech Stack

| Layer          | Technology         | Version/Notes                        |
| -------------- | ------------------ | ------------------------------------ |
| Runtime        | Node.js            | >=22 required (`.nvmrc`)             |
| Runtime        | Cloudflare Workers | Edge-deployed                        |
| Build          | npm workspaces     | Monorepo management                  |
| Languages      | JavaScript         | Primary (.js / .mjs)                 |
| Languages      | TypeScript         | Type checking (`tsc`) & defs (.d.ts) |
| Languages      | Go / Python        | Operations, CI checks, PPTX build    |
| Frameworks     | Commander.js       | CLI tooling                          |
| Frameworks     | Playwright         | E2E testing                          |
| Frameworks     | Jest / Node Test   | Unit & integration testing           |
| Infrastructure | Cloudflare D1      | SQLite databases (`JOB_DB`, content) |
| Infrastructure | Cloudflare KV      | Key-value storage                    |
| Infrastructure | Cloudflare Queues  | Async crawl & notification queues    |
| Infrastructure | Cloudflare Workers | Edge compute, Browser Rendering, AI  |
| Infrastructure | Terraform          | IaC data sources for Cloudflare      |
| CI/CD          | GitHub Actions     | Validation pipeline                  |
| CI/CD          | CF Workers Builds  | Deploy authority                     |
| Monitoring     | Grafana            | Metrics visualization                |
| Monitoring     | Loki               | Log aggregation                      |
| Monitoring     | Prometheus         | Metrics collection                   |

## System Architecture

```text
git push (master)
        │
        ├─────────────────────────────────┐
        ▼                                 ▼
Cloudflare Workers Builds          GitHub Actions ci.yml (validate)
(WORKERS_CI=1, npm run build)      one read-only validation job
        │                           (no E2E or deployment)
        ▼
resume Worker (apps/portfolio/entry.js)
  ├── portfolio routes (resume.jclee.me: /, /en, /ja)
  ├── /job/* → apps/job-dashboard (in-process module + /job/mcp)
  └── scheduled() ← Cron Triggers (0 21 * * *, 0 * * * *)
        │
        ▼
6 Workflows · 2 Queues · BrowserSessionDO · D1 (JOB_DB) · KV (SESSIONS, RATE_LIMIT_KV, NONCE_KV)

D1 content_files ──▶ npm run content:pull / ensure ──▶ packages/data + apps/portfolio (build-time inline)
```

## Directory Structure

```text
./
├── apps/
│   ├── portfolio/              # CF Worker: KO/EN/JA portfolio & edge entry
│   └── job-dashboard/          # Dashboard API, Workflows, Collectors, MCP (in-process)
├── packages/
│   ├── cli/                    # Commander.js CLI for resume operations
│   ├── env/                    # Environment validation + type-safe secrets
│   ├── data/                   # SSoT schema + materialized resume content
│   ├── shared/                 # @resume/shared: cross-worker utilities (logger, errors, clients, etc.)
│   ├── types/                  # Canonical JSDoc/TS type definitions (zero runtime deps)
│   ├── schemas/                # Runtime Zod validation schemas
│   └── contracts/              # OpenAPI spec + Worker Env interface
├── infrastructure/
│   ├── cloudflare/             # Terraform (Cloudflare resources)
│   ├── configs/                # Alertmanager, Grafana, Prometheus, Tempo configs
│   ├── docker/                 # Monitoring compose file
│   ├── mocks/                  # Cloudflare binding mocks
│   └── monitoring/             # Grafana dashboards, SLOs, logging, tracing
├── tools/
│   ├── scripts/                # Build, content-pack, deployment, verification, utils
│   └── ci/                     # Standalone CI validation checks
├── tests/
│   ├── unit/                   # Jest unit suites
│   ├── e2e/                    # Playwright end-to-end tests
│   ├── fixtures/               # Synthetic content-pack fixtures for CI/local preview
│   └── integration/            # Integration tests
├── docs/                       # Architecture, ADRs, guides, reference records
├── ta/                         # Presentation materials (only guidance tracked)
├── third_party/                # License-review records
├── .github/
│   └── workflows/ci.yml        # Validation-only CI (never deploys)
├── package.json                # Root workspace config
├── wrangler.jsonc              # Merged resume Worker config (bindings, crons)
├── tsconfig.base.json          # TypeScript base checking config
├── tsconfig.strict.json        # Strict typecheck allowlist gate
├── eslint.config.cjs           # ESLint flat config
├── jest.config.cjs             # Jest test config
└── playwright.config.js        # Playwright E2E config
```

## Data Flow

### 1. Resume Data Flow

```text
packages/data/resumes/ (master JSON)
           │
           ▼ npm run sync:data
apps/portfolio/data.json
           │
           ▼ node generate-worker.js
apps/portfolio/worker.js (build-time inline)
           │
           ▼ CF Workers Builds
Cloudflare Edge (resume.jclee.me)
```

The resume data originates from `packages/data/resumes/` as the single source of
truth. The `sync:data` script propagates changes to `apps/portfolio/data.json`.
During build, `generate-worker.js` inlines the HTML, CSS, and data into
`worker.js` at build-time, resulting in zero runtime I/O for the portfolio.

### 2. Job Automation Flow

```text
Cron Triggers (0 21 * * *, 0 * * * *) or /job/api/* · /job/mcp requests
           │
           ▼
resume Worker scheduled()/fetch() → apps/job-dashboard handlers
           │
           ▼ Workflows + Queues + Collectors
- Public/Big-Tech Collectors: alio, cleaneye (data.go.kr Open API), gojobs, amazon, line, naver, daangn, kakao
- Resume Sync (4 platforms): Wanted, JobKorea, SK Careers, Remember
- Auto-Apply & History Sync: Wanted, Remember, JobKorea
           │
           ▼ store results & notify
D1 JOB_DB (applications, job_search_results, sync_logs, content_files) · KV (SESSIONS, RATE_LIMIT_KV, NONCE_KV) · Notification Queue (Slack)
```

Scheduled job automation runs inside the merged `resume` Worker: Cron Triggers
invoke `scheduled()`, which routes through
`apps/job-dashboard/src/handlers/scheduled/cron-router.js` into Cloudflare Workflows and
Queues:

- `0 21 * * *` (06:00 KST): Refreshes the Wanted session, syncs application history
  (`wanted`, `jobkorea`, `remember`), starts `CleanupWorkflow`, starts
  `ResumeSyncWorkflow` (`wrangler.jsonc` sets `"RESUME_SYNC_CRON_DRY_RUN": "false"`
  for live production sync; the code falls back to `dryRun: true` when unset), and
  conditionally starts `ApplicationWorkflow` on Wanted and Remember when enabled in
  D1 and `AUTO_APPLY_CRON_ENABLED` is not `false`.
- `0 * * * *` (hourly): Starts `HealthCheckWorkflow`, triggers weekly
  `DailyReportWorkflow` (`Monday 00:00 UTC`), and runs public-sector + big-tech job
  collection at `22`, `04`, and `10 UTC` (`07`, `13`, `19 KST`) covering `alio`,
  `cleaneye` (via `data.go.kr` Open API automatically when `DATA_GO_KR_API_KEY` is
  set, overridable via `CLEANEYE_CRON_ENABLED`), `gojobs`, `amazon`, `line`, `naver`,
  `daangn`, and `kakao`.

The dashboard API and stateless remote MCP server (`/job/mcp`) are served by the
job-dashboard module imported directly into the portfolio Worker — no Service Binding,
no separate deployment. The retired local job-server runtime is recorded in
[ADR 0010](adr/0010-retire-local-job-server.md).

### 3. CI/CD Flow

```text
git push (master)
           │
           ├──────────────────────────────┐
           ▼                              ▼
Cloudflare Workers Builds          GitHub Actions ci.yml (validate)
(npm run build, deploy)            lint, typecheck, tests, contracts,
                                   Wrangler bundle dry-run
```

Cloudflare Workers Builds is the only deploy path: it runs `npm run build` and
deploys the merged `resume` Worker on every push to `master`. GitHub Actions
runs one read-only `validate` job (`.github/workflows/ci.yml`) on pushes and
pull requests. It does not run E2E tests or deploy.

## Deployment

| App                | Domain                  | Platform           | Deploy Method                |
| ------------------ | ----------------------- | ------------------ | ---------------------------- |
| Portfolio Worker   | `resume.jclee.me`       | Cloudflare Workers | CF Workers Builds (git push) |
| Job Dashboard      | `resume.jclee.me/job/*` | Cloudflare Workers | CF Workers Builds (git push) |
| Retired Job Server | Historical (ADR 0010)   | Node.js + Fastify  | Retired; see ADR 0010        |

**Deploy authority**: Cloudflare Workers Builds deploys the merged `resume`
worker on push to `master`. GitHub Actions is CI only and never deploys. The
portfolio worker imports the job-dashboard worker module in-process (no Service
Binding) and routes `/job/*` requests via `jobWorker.fetch(request, env, ctx)`.
See [ADR 0009](adr/0009-single-worker-consolidation.md) (supersedes ADR 0007).

## Storage & Runtime Bindings

| Binding              | Type           | Used By                    | Purpose                                                                             |
| -------------------- | -------------- | -------------------------- | ----------------------------------------------------------------------------------- |
| `JOB_DB`             | D1             | Merged Worker (`resume`)   | Applications, collected postings, sync logs, pack                                   |
| `SESSIONS`           | KV             | Both (shared, intentional) | Encrypted sessions, sync backups, health probes                                     |
| `RATE_LIMIT_KV`      | KV             | Both (shared, intentional) | Dashboard rate limiter and notification DLQ records                                 |
| `NONCE_KV`           | KV             | Both (shared, intentional) | Webhook replay nonces                                                               |
| `CRAWL_TASKS`        | Queue          | Merged Worker (`resume`)   | Asynchronous crawl task queue (`crawl-tasks-dlq`)                                   |
| `NOTIFICATION_QUEUE` | Queue          | Merged Worker (`resume`)   | Notification delivery queue (`notifications-dlq`)                                   |
| `BROWSER_SESSION`    | Durable Object | Job Dashboard module       | `BrowserSessionDO` browser acquisition coordination                                 |
| `MYBROWSER`          | Browser Run    | Job Dashboard module       | Cloudflare Browser Rendering session binding                                        |
| `AI`                 | Workers AI     | Merged Worker (`resume`)   | Workers AI inference binding                                                        |
| `ASSETS`             | Assets         | Portfolio entry            | Static portfolio files (`apps/portfolio/assets`)                                    |
| 6 Workflows          | Workflows      | Job Dashboard module       | `JobCrawling`, `Application`, `ResumeSync`, `DailyReport`, `HealthCheck`, `Cleanup` |

## Workspaces

| Package                        | Path                  | Type    | Description                                            |
| ------------------------------ | --------------------- | ------- | ------------------------------------------------------ |
| `@resume/portfolio-worker`     | `apps/portfolio/`     | App     | CF Worker: KO/EN/JA portfolio & edge entry             |
| `@resume/job-dashboard-worker` | `apps/job-dashboard/` | Module  | Dashboard API, Workflows, Collectors, MCP (in-process) |
| `@resume/shared`               | `packages/shared/`    | Package | Cross-worker shared kernel                             |
| `@resume/cli`                  | `packages/cli/`       | Package | Commander.js CLI (ESM)                                 |
| `@resume/data`                 | `packages/data/`      | Package | Resume data SSoT                                       |
| `@resume/env`                  | `packages/env/`       | Package | Runtime environment validation                         |
| `@resume/types`                | `packages/types/`     | Package | Canonical JSDoc/TS domain types                        |
| `@resume/schemas`              | `packages/schemas/`   | Package | Zod runtime schemas                                    |
| `@resume/contracts`            | `packages/contracts/` | Package | OpenAPI spec + Worker env contract                     |

## Key Design Decisions

### Layer-based Monorepo

The project uses npm workspaces to organize code into two logical layers:
`apps/` contains deployable applications (portfolio worker,
job-dashboard) while `packages/` contains shared libraries (CLI, data). This
separation enforces clean boundaries between deployables and reusable code.

### Build-time Asset Inlining

The portfolio worker embeds all assets (HTML, CSS, data) at build-time rather
than fetching them at runtime. The `generate-worker.js` script escapes template
literals, computes CSP hashes, and inlines content into `worker.js`. This
approach eliminates runtime I/O and ensures consistent content delivery from the
edge.

### Single-Worker Architecture (Post-Consolidation)

The portfolio worker (`apps/portfolio/entry.js`) imports the job-dashboard
worker module in-process: `import jobWorker from
'../job-dashboard/src/index.js'`. `/job/*` requests are routed via direct
function call `jobWorker.fetch(request, env, ctx)` — no Service Binding
round-trip. The merged `resume` worker registers all 6 Workflow classes and the
`BrowserSessionDO` Durable Object directly. A single `wrangler deploy` per push
to `master` updates the entire system. Shared concerns (platform API clients,
Logger, error types, user-agent parsing, job categories,
browser automation, retry/rate-limit primitives) live in `@resume/shared`. See [ADR
0009](adr/0009-single-worker-consolidation.md) for the full architecture
rationale (supersedes ADR 0007).

## Related Documentation

- [Deployment Pipeline](architecture/DEPLOYMENT_PIPELINE.md) - CI/CD architecture details
- [System Overview](architecture/system-overview.md) - Current runtime composition overview
- [Component Inventory](architecture/component-inventory.md) - Workspace and directory inventory
- [Infrastructure Guide](guides/INFRASTRUCTURE.md) - Resource and topology reference
- [MCP Server Guide](guides/MCP_SERVER.md) - Remote `/job/mcp` setup and tools
- [Monitoring Setup](guides/MONITORING_SETUP.md) - Prometheus, Grafana, Loki configuration
