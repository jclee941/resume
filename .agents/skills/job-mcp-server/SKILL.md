---
name: job-mcp-server
description: >-
  Connects to and invokes the in-process stateless remote MCP server at
  POST /job/mcp using ADMIN_TOKEN Bearer authentication and 20 read/write tools.
  Use when querying or operating the live dashboard, workflows, master resume, or
  D1 content files over JSON-RPC.
---

# Remote MCP Server (`/job/mcp`)

Provides stateless Streamable HTTP JSON-RPC access to dashboard operations and
read-only D1 `content_files` queries inside the Worker (`apps/job-dashboard/src/mcp/`).

## Transport & Authentication Rules

- **Endpoint**: `POST https://resume.jclee.me/job/mcp` (`POST`-only guard).
- **Required headers**:
  - `Content-Type: application/json`
  - `Accept: application/json, text/event-stream` (missing either returns `406`)
  - `Authorization: Bearer $ADMIN_TOKEN` (HMAC session cookies are rejected)
- **Secret injection**: Never store or print `$ADMIN_TOKEN` in plaintext; resolve
  it on demand via `ADMIN_TOKEN="op://homelab/resume/ADMIN_TOKEN" op run` inside
  a login shell (`bash -lc`).
- **Rate limit**: Protected by fail-closed `TokenBucketRateLimiter` backed by
  `RATE_LIMIT_KV`.

## Tool Catalog (20 Tools)

### Read Tools (12)

- `get_status`, `list_applications`, `get_application`, `get_stats`, `get_report`
- `get_auto_apply_status`, `get_auto_apply_config`, `get_workflow_instance`
- `list_profile_sync_history`, `get_master_resume`
- `list_content_files`, `get_content_file` (refuses bodies above 1 MiB)

### Write Tools (8)

- `run_auto_apply`, `approve_application`, `reject_application`,
  `update_application_status`
- `start_resume_sync`, `start_job_crawl`, `sync_application_history`,
  `refresh_platform_session`

## Verification

Verify connectivity with `tools/list` and a read-only call such as
`get_master_resume`:

```bash
bash -lc 'ADMIN_TOKEN="op://homelab/resume/ADMIN_TOKEN" op run -- node -e "
fetch(\"https://resume.jclee.me/job/mcp\", {
  method: \"POST\",
  headers: {
    \"Content-Type\": \"application/json\",
    \"Accept\": \"application/json, text/event-stream\",
    \"Authorization\": \"Bearer \" + process.env.ADMIN_TOKEN
  },
  body: JSON.stringify({ jsonrpc: \"2.0\", id: 1, method: \"tools/list\", params: {} })
}).then(r => r.text()).then(t => console.log(t.slice(0, 400)));
"'
```

For `get_workflow_instance`, pass valid `workflowType` enum values:
`"job-crawling"`, `"application"`, `"resume-sync"`, `"daily-report"`,
`"health-check"`, or `"cleanup"`.
