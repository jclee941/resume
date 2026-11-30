---
name: content-pack-d1
description: >-
  Synchronizes the private content pack between local workspace files and
  Cloudflare D1 `content_files` and enforces tracked git leak guards. Use when
  pulling, pushing, checking status, materializing fixtures, or auditing git for
  private pack data.
---

# Content Pack D1 & Privacy Guard (ADR 0011)

Manages out-of-git personal content under `tools/scripts/content/cli.mjs` and
prevents accidental commits of private resume packets or personal identifiers.

## Build & Storage Policy

- **GitHub CI**: sets `CONTENT_SOURCE=fixtures` to materialize committed fake
  fixture data without Cloudflare credentials.
- **Cloudflare Workers Builds**: sets `WORKERS_CI=1`, refuses fixtures, and fails
  closed if D1 pull fails.
- **Local builds**: `npm run content:ensure` requires either pulled local pack
  files or explicit `CONTENT_SOURCE=fixtures` (never run fixtures mode over a
  live personal workspace unless intentionally switching to fixture mode).

## Commands

Wrap live D1 commands in a login shell with the 1Password native SDK runner so
`OP_SERVICE_ACCOUNT_TOKEN` and `CLOUDFLARE_*` resolve safely:

```bash
bash -lc 'npm run op:native:run -- --env-file ../../.env.1password --auth service-account -- npm run content:status'
bash -lc 'npm run op:native:run -- --env-file ../../.env.1password --auth service-account -- npm run content:push -- --dry-run'
bash -lc 'npm run op:native:run -- --env-file ../../.env.1password --auth service-account -- npm run content:push'
```

Additional CLI subcommands (`tools/scripts/content/cli.mjs`):

- `npm run content:pull` — materialize D1 `content_files` into local pack paths
  (or `CONTENT_SOURCE=fixtures npm run content:pull -- --source fixtures`).
- `npm run content:push -- --prune` — delete remote `content_files` rows absent
  from the local pack (inspect `--dry-run` first).
- `npm run content:manifest` — print file count or write SHA-256 manifest JSON.
- `npm run content:guard` / `node tools/scripts/content/cli.mjs guard --tracked`
  — scan staged or tracked files against pack paths and materialized personal tokens.

## Verification

- When `packages/data/resumes/master/resume_data.json` changes, confirm
  `content:push` prints `updated resumes master row` in addition to `pushed <N> files`.
- Before every commit, confirm `node tools/scripts/content/cli.mjs guard --tracked`
  exits `0`.
