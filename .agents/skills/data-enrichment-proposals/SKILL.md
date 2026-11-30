---
name: data-enrichment-proposals
description: >-
  Generates and applies structured resume improvement proposals from GitHub
  activity, application history, and AI analysis via Go enrichment tools and
  builds full automation verification suites. Use when enriching SSoT proposals or
  validating proposal workflows.
---

# Data Enrichment & Proposals

Turns GitHub repository activity, application records, and AI model outputs into
schema-checked proposals (`tools/scripts/enrichment/` and `tools/scripts/sync/`).

## Commands

- Generate proposals from individual or combined sources:

  ```bash
  npm run enrich:github
  npm run enrich:skills
  npm run enrich:ai
  npm run enrich:all
  ```

  `enrich:skills` accepts an application-record file via `-data`.

- Apply approved proposals atomically (`tools/scripts/sync/apply-proposals.go`):

  ```bash
  npm run sync:proposals
  ```

- Run combined SSoT or full verification automation loops:

  ```bash
  npm run automate:ssot
  npm run automate:full
  ```

## Verification & Guardrails

1. Run Go unit suites for sync and enrichment:

   ```bash
   go -C tools/scripts test ./sync
   go -C tools/scripts/enrichment test ./...
   ```

2. Validate resulting SSoT against schema before syncing web/PDF artifacts:

   ```bash
   npm run verify:ssot
   ```

3. Never treat generated proposals as canonical truth or commit personal proposal
   payloads; tracked `packages/data/proposals/` contains lifecycle placeholders
   only, and generators must not fabricate metrics or unverified facts.
