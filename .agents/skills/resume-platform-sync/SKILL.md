---
name: resume-platform-sync
description: >-
  Syncs master SSoT resume changes to D1 and external Korean job platforms
  (Wanted, JobKorea, Remember), manages platform session refresh, and handles
  inbound JobKorea 2FA emails. Use when propagating updated resume data to live
  platforms or debugging sync runs.
---

# Resume Platform Sync & Sessions

Keeps external job platform profiles synchronized with the updated master
resume (`resume_data.json` stored in D1 `resumes` row `id = 'master'`).

## End-to-End Sync Sequence

1. Update and rebuild local SSoT first using the `portfolio-ssot-build` and
   `document-generation` skills.
2. Push updated files and the master resume row to D1 using `content-pack-d1`:

   ```bash
   bash -lc 'npm run op:native:run -- --env-file ../../.env.1password --auth service-account -- npm run content:push'
   ```

   Alternatively, `PUT /job/api/resume/master` accepts `{ resumeId, source, ssotData }`
   when authenticated with `Authorization: Bearer $ADMIN_TOKEN` and double-submit
   CSRF (`Cookie: csrf_token=...` + `X-CSRF-Token`).

3. Dry-run and verify before live write:
   - Call MCP tool `get_master_resume` to check `meta.updatedAt` and `sections.careers.count`.
   - Call `start_resume_sync` with `{"dryRun": true}` first, inspect status via
     `get_workflow_instance` (`workflowType: "resume-sync"`), then run `{"dryRun": false}`.
   - REST equivalents: `POST /job/api/workflows/resume-sync`,
     `POST /job/api/automation/resume`, `GET /job/api/automation/profile-sync/history`.

## Platform Sessions & JobKorea 2FA

- **Scheduled sync**: `wrangler.jsonc` sets `RESUME_SYNC_CRON_DRY_RUN: "false"` and
  schedules `0 21 * * *` (`06:00` KST). `cron-router.js` refreshes Wanted sessions
  before running history sync and starting `ResumeSyncWorkflow`.
- **JobKorea login & 2FA**: Do not replay KV cookies across Browser Rendering
  instances for JobKorea (`handlers/AGENTS.md`); JobKorea steps log in inside
  the active browser and persist trust cookies in `auth:jobkorea-trust`.
- **Inbound email handler**: `apps/job-dashboard/src/handlers/email/inbound-mail.js`
  receives routed 2FA emails on the Worker `email()` export, stores codes in KV
  (`jobkorea:2fa:code`, 300s TTL), and relays forwarding confirmations to Telegram.
- **Session management**: MCP `refresh_platform_session`, `GET /job/api/auth/status`,
  `POST /job/api/auth/set`, `DELETE /job/api/auth/:platform`.

## Verification

- Call `list_profile_sync_history` via MCP (or `GET /job/api/automation/profile-sync/history`)
  and `get_workflow_instance` to confirm `complete` status after a live run.
