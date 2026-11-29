# Component Inventory

## Core Parts

| Part          | Path                                    | Type        | Description                                                              |
| ------------- | --------------------------------------- | ----------- | ------------------------------------------------------------------------ |
| Web Worker    | `apps/portfolio/`                       | Web/Backend | Single Cloudflare Worker entry (`entry.js`) serving KO/EN/JA + `/job/*`  |
| Job Dashboard | `apps/job-dashboard/`                   | Module      | In-process dashboard API, 6 Workflows, collectors, `/job/mcp` (ADR 0009) |
| Shared Kernel | `packages/shared/`                      | Package     | Cross-cutting clients, crypto, rate limiting, retries, platform sync     |
| Contracts     | `packages/contracts/`                   | Package     | Canonical OpenAPI specification (`openapi.yaml`) and Worker env schema   |
| Schemas/Types | `packages/schemas/` & `packages/types/` | Packages    | Runtime Zod validators and canonical JSDoc/TS domain typedefs            |
| Env Parser    | `packages/env/`                         | Package     | Boot-time Zod environment validation                                     |
| Resume CLI    | `packages/cli/`                         | CLI         | Node.js tool for deploy/health verification helpers                      |
| Resume Data   | `packages/data/`                        | Data        | SSoT resume schema and D1-materialized personal variants (ADR 0011)      |
| Automation    | `tools/scripts/`                        | Tooling/Ops | Build, content-pack sync/guard, verification, and Go operations tools    |

## Key Files & Directories

- `wrangler.jsonc`: Authoritative Worker configuration (bindings, Queues, Workflows, crons).
- `apps/portfolio/entry.js`: Main entry point for the merged `resume` Worker.
- `apps/portfolio/generate-worker.js`: Build script for inlining assets and calculating CSP hashes.
- `apps/job-dashboard/src/index.js`: Dashboard HTTP, Queue, Scheduled, Email, and MCP dispatcher.
- `packages/contracts/openapi.yaml`: Canonical dashboard REST API contract.
- `packages/cli/bin/run.js`: Entry point for `resume-cli`.
- `tools/scripts/content/cli.mjs`: D1 `content_files` transport (`pull`/`push`/`ensure`/`guard`).
- `tests/`: Jest unit suites (`tests/unit/`), Playwright E2E tests (`tests/e2e/`), and synthetic content-pack fixtures (`tests/fixtures/content-pack/`).

## External Integrations

- **Cloudflare**: Edge Worker runtime, D1, KV, Queues, Workflows, Browser Rendering, and Workers Builds deployment.
- **Public & Job Platforms**: `apis.data.go.kr` Cleaneye Open API (`openApiEmployInfo`), JobAlio, Gojobs, big-tech career portals, Wanted, JobKorea, SK Careers, Remember.
- **Grafana / Prometheus / Loki**: Observability stack.
- **GitHub Actions**: Read-only validation CI (Cloudflare Workers Builds owns production deployment).
