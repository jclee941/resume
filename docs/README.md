# Documentation Index

> Parent: [AGENTS.md](AGENTS.md)

This index separates current guidance from superseded decisions and historical
context. ADR files stay in place so their decision history remains intact.

## Accepted

- [ADR 0001: Monorepo Structure](adr/0001-monorepo-structure.md) — accepted;
  its former Bazel facade portion is superseded by ADR 0008.
- [ADR 0002: Zero-Runtime I/O](adr/0002-zero-runtime-io.md)
- [ADR 0003: Resume Data Single Source of Truth](adr/0003-single-source-of-truth.md)
- [ADR 0004: Stealth-First Crawling](adr/0004-stealth-crawling.md)
- [ADR 0005: Cloudflare Workers](adr/0005-cloudflare-workers.md)
- [ADR 0008: Drop the Bazel Facade](adr/0008-drop-bazel-facade.md)
- [ADR 0009: Single-Worker Consolidation](adr/0009-single-worker-consolidation.md)
- [ADR 0010: Retire the Local job-server](adr/0010-retire-local-job-server.md)
- [ADR 0011: Keep personal content in D1, not in git](adr/0011-content-pack-in-d1.md)

## Superseded

- [ADR 0006: Single-Worker Architecture](adr/0006-single-worker-architecture.md) —
  superseded by ADR 0007.
- [ADR 0007: MSA Service Split](adr/0007-msa-service-split.md) — superseded by
  ADR 0009.

## Current Architecture

- [Architecture Directory Index](architecture/README.md)
- [Architecture](ARCHITECTURE.md) — canonical current-state overview.
- [System Overview](architecture/system-overview.md)
- [Component Inventory](architecture/component-inventory.md)
- [Deployment Pipeline](architecture/DEPLOYMENT_PIPELINE.md)
- [KV Ownership](architecture/kv-ownership.md)
- [Project Context](architecture/project-context.md)

## Guides/Runbooks

- [Guides Directory Index](guides/README.md)
- [Quick Start](guides/QUICK_START.md)
- [Content Pack](guides/CONTENT_PACK.md)
- [MCP Server](guides/MCP_SERVER.md)
- [1Password Resume Secrets](guides/ONEPASSWORD_RESUME_SECRETS.md)
- [Local Debugging](guides/LOCAL_DEBUGGING.md)
- [Project Structure Map](guides/PROJECT_STRUCTURE_MAP.md)
- [Manual Deployment](guides/MANUAL_DEPLOYMENT_GUIDE.md)
- [Cloudflare GitHub Auto Deploy](guides/CLOUDFLARE_GITHUB_AUTO_DEPLOY.md)
- [CI/CD Automation](guides/CI_CD_AUTOMATION.md)
- [Final Deployment Checklist](guides/FINAL_DEPLOYMENT_CHECKLIST.md)
- [Monitoring Setup](guides/MONITORING_SETUP.md)
- [Monitoring](guides/MONITORING_GUIDE.md)
- [Dashboard Endpoints](guides/DASHBOARD_ENDPOINTS.md)
- [Infrastructure](guides/INFRASTRUCTURE.md)
- [Cloudflare API Token Setup](guides/CF_API_TOKEN_SETUP.md)
- [Cloudflare Authentication](guides/CLOUDFLARE_AUTH_METHODS.md)
- [Slack Integration](guides/SLACK_INTEGRATION.md)
- [Troubleshooting](guides/TROUBLESHOOTING.md)
- [Canonical Job URL Migration](guides/CANONICAL_JOB_URL_MIGRATION.md)
- [Fetch Error Guide](guides/FETCH_ERROR_GUIDE.md)
- [TypeScript Session Troubleshooting](guides/TS_SESSION_TROUBLESHOOTING.md)
- [API Reference](api/README.md)

## Historical/Planning

- [Job Dashboard Route Integration Report](architecture/JOB_JCLEE_ME_IMPLEMENTATION.md) —
  archived and superseded.

Time-bound audits, session reviews, implementation plans, and retired guidance
remain in their existing paths where tracked. Treat them as context rather than
current architecture. The previously removed reports (36 session reports),
analysis (8 analyses), planning (9 roadmaps), testing (2 ULW artifacts), and
continuity ledgers directories under docs remain recoverable through Git
history. No history is relocated by this index.

## Document Standards

- Use ADRs for durable decisions that need a stable record.
- Use architecture docs for current system shape, guides for operator runbooks,
  and reports or analysis only for historical context.
- Create a new doc only when an existing canonical doc cannot absorb the change
  cleanly.
- Follow the `docs/AGENTS.md` hierarchy for docs-specific context, and check
  child `AGENTS.md` files in runtime areas when a doc points at a live
  subsystem.
