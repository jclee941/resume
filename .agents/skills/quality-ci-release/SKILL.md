---
name: quality-ci-release
description: >-
  Runs repository linting, formatting, naming checks, OpenAPI validation, unit
  and Go/Python tests, architecture governance checks, and PR submission. Use
  before committing changes, diagnosing CI failures, or opening a pull request.
---

# Quality Checks, CI Governance & Release

Runs the same read-only validation checks enforced by `.github/workflows/ci.yml`
and prepares commits and pull requests conforming to `master: PR + Validate`.

## Pre-Commit & CI Gate Sequence

1. **Leak guard & formatting**:

   ```bash
   npm run content:guard
   node tools/scripts/content/cli.mjs guard --tracked
   npm run format:check
   ```

2. **Lint, naming, and `AGENTS.md` compliance**:

   ```bash
   npm run lint
   npm run lint:naming
   npm run lint:agents
   ```

   `validate-monorepo-naming.mjs` forbids tracked `.sh` scripts outside
   `.githooks/` and catch-all module names (`utils`, `helpers`, `misc`).

3. **Typechecks, contracts, and architecture hardening**:

   ```bash
   npm run typecheck
   npm run typecheck:strict
   npm run validate:openapi
   npm run verify:architecture-hardening:core
   ```

4. **Test suites**:

   ```bash
   npm test
   ```

   If `packages/schemas` changes, rebuild tracked CJS before validating:

   ```bash
   npm run build:cjs --workspace=@resume/schemas
   ```

## PR & Release Workflow

- Do not commit directly to protected `master`; open a feature branch with a
  Conventional Commit PR title (`feat(...)`, `fix(...)`, `docs(...)`).
- Automated PR helper (`tools/scripts/release/pr`):

  ```bash
  npm run pr
  ```

- Version/release tooling (`tools/scripts/release/AGENTS.md`):
  - `npm run version:bump`
  - `go -C tools/scripts run ./release/next-version`
  - `go -C tools/scripts run ./release/publish`
- Never add write permissions to CI, treat `affected` or env-drift checks as
  blocking CI gates, or commit secrets/personal content.
