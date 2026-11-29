# API Reference

> **Authority:** The
> [OpenAPI specification](../../packages/contracts/openapi.yaml) is canonical.
> The route tables below are a navigation summary and may lag behind the
> specification.

This document summarizes public and internal API surfaces for the portfolio
worker, job dashboard worker, and CLI commands.

## Portfolio Worker (Edge)

Base URL: `https://resume.jclee.me`

### Routes

| Method | Path             | Description                                   |
| ------ | ---------------- | --------------------------------------------- |
| GET    | `/`              | Primary portfolio page (default language).    |
| GET    | `/en`            | English portfolio page.                       |
| GET    | `/ja`            | Japanese portfolio page.                      |
| GET    | `/health`        | Health endpoint for service checks.           |
| GET    | `/metrics`       | Prometheus-style metrics endpoint.            |
| GET    | `/sitemap.xml`   | XML sitemap for search engines.               |
| GET    | `/robots.txt`    | Robots policy for crawlers.                   |
| GET    | `/manifest.json` | Web app manifest for installability metadata. |

### Job Route Dispatch

| Method | Path     | Description                                                             |
| ------ | -------- | ----------------------------------------------------------------------- |
| ANY    | `/job/*` | Dispatched from portfolio entry worker to the dashboard worker handler. |

## Dashboard Worker API

Base URL (routed through portfolio): `https://resume.jclee.me/job`

### Core Endpoints

| Method         | Path                                       | Description                                          |
| -------------- | ------------------------------------------ | ---------------------------------------------------- |
| GET            | `/api/health`                              | Worker and dependency health status.                 |
| GET/POST       | `/api/applications`                        | List applications or create a new application entry. |
| GET/PUT/DELETE | `/api/applications/:id`                    | Retrieve, update, or delete one application.         |
| PUT            | `/api/applications/:id/status`             | Update application status.                           |
| POST           | `/api/applications/sync`                   | Sync real application history across platforms.      |
| POST           | `/api/public-jobs/collect`                 | Collect public-sector and big-tech IT/security jobs. |
| POST           | `/api/workflows/job-crawling`              | Start job crawling workflow instance.                |
| POST           | `/api/workflows/application`               | Start application workflow instance.                 |
| POST           | `/api/workflows/resume-sync`               | Start resume sync workflow instance.                 |
| POST           | `/api/workflows/daily-report`              | Start daily report workflow instance.                |
| GET            | `/api/workflows/:workflowType/:instanceId` | Retrieve workflow instance status/output.            |
| POST           | `/mcp`                                     | Stateless remote MCP JSON-RPC endpoint (`/job/mcp`). |

## CLI Reference

Binary: `resume-cli` (entrypoint: `packages/cli/bin/run.js`)

### Commands

| Command             | Description                                              |
| ------------------- | -------------------------------------------------------- |
| `resume-cli deploy` | Deploy services/workers using Wrangler wrapper options.  |
| `resume-cli verify` | Check live health endpoints (also `npm run cli:verify`). |

D1 schema changes use Wrangler's native migrations for `JOB_DB`:
`npx wrangler d1 migrations list job-dashboard-db --remote` and
`npx wrangler d1 migrations apply job-dashboard-db --remote` (files in
`apps/job-dashboard/migrations/`).
