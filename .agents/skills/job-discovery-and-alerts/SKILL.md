---
name: job-discovery-and-alerts
description: >-
  Triggers and inspects job crawling, public-sector and big-tech collectors,
  Cleaneye API collection, hourly cron schedules, and Slack alerts. Use when
  discovering openings, querying job stats or reports, or debugging collector
  runs.
---

# Job Discovery & Alerts

Operates automated job collection across domestic platforms, public-sector feeds,
and big-tech career pages, plus Slack notifications and reporting.

## Components

- Workflow: `JobCrawlingWorkflow` (`apps/job-dashboard/src/workflows/job-crawling.js`),
  orchestrating `crawl-tasks` queue messages via `apps/job-dashboard/src/queues/`.
- Collectors:
  - `apps/job-dashboard/src/services/public-jobs/collect.js` (`PUBLIC_JOB_SOURCES`,
    including Cleaneye via `DATA_GO_KR_API_KEY`).
  - `apps/job-dashboard/src/services/bigtech-jobs/` (`BIGTECH_COLLECTORS`).
- Cron schedule (`wrangler.jsonc` & `apps/job-dashboard/src/handlers/scheduled/cron-router.js`):
  - `0 * * * *` triggers hourly `HealthCheckWorkflow` and runs public-sector /
    big-tech collection at `22`, `4`, `10` UTC (`07`, `13`, `19` KST).
  - `0 21 * * *` (`06:00` KST) refreshes Wanted session cookies, syncs history,
    and dispatches `ResumeSyncWorkflow`, `CleanupWorkflow`, and `DailyReportWorkflow`.

## Execution Paths

1. Trigger via MCP (`POST https://resume.jclee.me/job/mcp` using the
   `job-mcp-server` skill):
   - Tool `start_job_crawl` (`{ sources, dryRun }` or keywords/limit filters).
   - Poll `get_workflow_instance` with `workflowType: "job-crawling"` and returned `instanceId`.
2. Trigger or inspect via authenticated REST (`apps/job-dashboard/src/routes/`):
   - `POST /job/api/workflows/job-crawling` and `GET /job/api/workflows/job-crawling/:instanceId`
   - `POST /job/api/workflows/daily-report`
   - `POST /job/api/automation/search` and `POST /job/api/automation/report`
   - `GET /job/api/stats`, `GET /job/api/stats/weekly`, `GET /job/api/report`, `GET /job/api/report/weekly`
3. Read status via MCP read tools: `get_status`, `get_stats`, `get_report`,
   `list_applications`.

## Guardrails

- Keep notifications routed through `NOTIFICATION_QUEUE` / `SLACK_WEBHOOK_URL` (or
  `SLACK_BOT_TOKEN` + `SLACK_CHANNEL_ID`); inspect `notifications-dlq` and
  `crawl-tasks-dlq` when alerts drop.
- Verify collected postings against D1 `applications` and historical company
  records before queueing any application workflow.
