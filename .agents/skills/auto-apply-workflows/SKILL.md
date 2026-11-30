---
name: auto-apply-workflows
description: >-
  Runs and verifies automated job application workflows, approval gates, queue
  dispatch, BrowserSessionDO locking, and foreign ATS stub dry-runs. Use when
  testing auto-apply pipelines, reviewing pending approvals, or running local ATS
  walkthroughs.
---

# Auto-Apply Workflows & Foreign ATS Dry-Run

Manages automated application orchestration (`ApplicationWorkflow`),
`DailyReportWorkflow`, `CleanupWorkflow`, queues (`crawl-tasks`, `notifications`
and their DLQs), and `BrowserSessionDO`.

## Real-Submit Safety Gates

Automated application submission strictly requires all of the following (`run-handler.js`, `mcp/AGENTS.md`):

- Enabled automation config (`GET /job/api/auto-apply/config` / `get_auto_apply_config`).
- Non-disabled target platform (`Saramin` is disabled in
  `apps/job-dashboard/src/handlers/auto-apply/constants.js`).
- Company deduplication check (`duplicate-company.js`) against D1 `applications`
  and synced history.
- Explicit candidate selection, `explicitSubmit`, `submitOptIn`, and matching
  `approvalId` before any real submission (`dryRun: false`) proceeds.

## Workflows & Queue Architecture

- `ApplicationWorkflow` (`apps/job-dashboard/src/workflows/application.js`)
- `DailyReportWorkflow` (`apps/job-dashboard/src/workflows/daily-report.js`)
- `CleanupWorkflow` (`apps/job-dashboard/src/workflows/cleanup.js`)
- `HealthCheckWorkflow` (`apps/job-dashboard/src/workflows/health-check.js`)
- `BrowserSessionDO` + `services/browser-session.js` serialize access to
  Cloudflare Browser Rendering (`MYBROWSER`).
- `queues/queue-consumer.js` (`routeQueueBatch`) dispatches batches; unknown
  message types throw to trigger retry / DLQ routing.

## Commands & Endpoints

1. Run the local foreign ATS dry-run harness (`greenhouse`, `lever`, `ashby` against
   the local stub server):

   ```bash
   npm run foreign-apply:dry-run -- --ats-stub
   ```

2. Trigger dry-run or inspect auto-apply via REST / MCP:
   - MCP tools: `get_auto_apply_status`, `get_auto_apply_config`,
     `run_auto_apply` (`dryRun: true` first), `approve_application`,
     `reject_application`, `update_application_status`, `sync_application_history`.
   - REST endpoints: `GET /job/api/auto-apply/status`, `POST /job/api/auto-apply/run`,
     `POST /job/api/auto-apply/start`, `GET /job/api/auto-apply/config`,
     `POST /job/api/workflows/application`, `PUT /job/api/applications/:id/status`,
     `POST /job/api/cleanup`.

## Verification

- Confirm `foreign-apply:dry-run -- --ats-stub` exits `0` with expected search,
  score, and stub summary lines.
- Check `get_workflow_instance` (`workflowType: "application"`) and D1
  `applications` / `application_timeline` status after approved runs.
