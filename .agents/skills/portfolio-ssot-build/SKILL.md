---
name: portfolio-ssot-build
description: >-
  Manages multilingual portfolio Single Source of Truth updates, schema
  validation, deterministic sync, and Cloudflare Worker generation. Use when
  editing localized resume JSON, hero copy, web overrides, portfolio UI modules,
  or debugging Worker build outputs.
---

# Portfolio SSoT & Worker Build

Updates the multilingual Single Source of Truth (SSoT), generates localized
portfolio data snapshots, and bundles the single Cloudflare Worker runtime.

## Canonical Sources

Materialized under `packages/data/resumes/master/` and `apps/portfolio/` (gitignored
when personal):

- `packages/data/resumes/master/resume_data.json` (Korean canonical master)
- `packages/data/resumes/master/resume_data_en.json` and `resume_data_ja.json`
- `packages/data/resumes/master/web-data-overrides.json`
- `packages/data/resumes/master/resume_schema.json` (tracked Draft-07 JSON Schema)
- `apps/portfolio/lib/hero-content-data.js` (hero positioning and proof copy)

Keep metric-free engineering prose across all SSoT copy: never add
percentages, ratios, or absolute performance metrics in resume or portfolio text.

## Workflow

1. Validate materialized sources and regenerate `apps/portfolio/data{,_en,_ja}.json`:

   ```bash
   npm run sync:data
   ```

2. Build the Worker bundle (runs `content:ensure` -> `sync:data` -> `build:worker`
   via `apps/portfolio/generate-worker.js` and `apps/portfolio/lib/build-orchestrator.js`):

   ```bash
   npm run build
   ```

3. Verify schema compliance and deterministic repeat-run SSoT output:

   ```bash
   npm run verify:ssot
   ```

4. Preview locally via Wrangler:

   ```bash
   npm run dev
   ```

## Guardrails

- Never hand-edit generated outputs (`apps/portfolio/worker.js`, `data*.json`,
  `index*.html`, or `sw.js`).
- Keep per-response dynamic CSP `nonce` + `'strict-dynamic'` and build-time
  `<style>` SHA-256 hashes intact; `sw.js` must never cache nonce-bearing HTML.
- Keep cross-app imports disallowed outside `apps/portfolio/entry.js` importing
  `apps/job-dashboard/src/index.js`.
- After personal SSoT edits, also run the `document-generation` and
  `content-pack-d1` skills so PDFs and live D1 stay aligned.
