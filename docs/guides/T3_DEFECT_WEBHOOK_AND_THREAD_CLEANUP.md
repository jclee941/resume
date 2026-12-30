# T3 Code 결함 수신 웹훅 및 쓰레드·워크트리 자동정리 운영 가이드

`jclee941/youtube`의 T3 Code 이벤트 기반 결함 웹훅(`t3_defect_webhook`) 및 쓰레드 자동정리(`t3_thread_organize(action="settle")` + `runOnSettle` + `worktree_gc`) 패턴을 `jclee941/resume` Cloudflare Worker 환경에 적용한 운영 기준서다.

## 1. 아키텍처 개요

1. **송신 계층 (`apps/job-dashboard/src/services/t3-defect-webhook/`)**:
   - **URL 검증 (`url.js`)**: HTTPS 전용(로컬 테스트용 loopback HTTP 예외), userinfo/fragment/사설 IP 차단.
   - **계약·정화 (`contract.js`)**: `schema_version="1"`, `actionable="true"`, `defect_key="<scope>:<stage>:<error_type>"`, `coalesce_key` 생성. Bearer/API 키/쿠키/이메일/휴대폰 번호 자동 마스킹.
   - **HMAC 서명 전송 (`client.js`)**: WebCrypto HMAC-SHA256 (`X-T3-Event: resume.defect`, `X-T3-Event-Id`, `X-T3-Signature-256: sha256=<hex>`), `redirect: 'manual'`, 유계 타임아웃(기본 4초).
   - **Fail-Open 디스패치 (`dispatch.js`)**: D1 `config`의 `t3_defect_webhook_v1` 정책(기본 `enabled: false` Safe-OFF) + Worker 시크릿 `T3_DEFECT_WEBHOOK_URL` / `T3_DEFECT_WEBHOOK_SECRET` 검증. `RATE_LIMIT_KV` 기반 `defect_key`별 쿨다운(기본 1800초)과 `notification_history` 감사 영수증 기록.
2. **자동 결함 송신 생산자**:
   - `ApplicationWorkflow` (`workflow-terminal.js`, `workflow-runner.js`): 전 플랫폼 검색 실패, 워크플로우 예외, 실제 지원/Slack 승인 제출 실패.
   - `ResumeSyncWorkflow` (`resume-sync-notifications.js`): 비-dryRun 플랫폼 동기화 실패.
   - `HealthCheckWorkflow` (`health-check/notifications.js`): 서비스/바인딩 비정상 감지.
   - `cron-router.js`: 세션 갱신·지원 이력 동기화·공고 수집·워크플로우 기동 실패.
   - `notification-dlq-handler.js`: 치명적 알림 DLQ 재시도 소진 또는 처리 오류.
3. **운영자 수동 제보 및 상태 조회**:
   - REST: `GET /job/api/ops/defect-webhook/status`, `POST /job/api/ops/defect-reports`
   - MCP: `get_defect_webhook_status`, `report_defect`
   - 통합 상태: `GET /job/api/auto-apply/status`의 `t3DefectWebhook` 및 `pendingApprovalsByPlatform`

## 2. D1 정책 (`config.key = 't3_defect_webhook_v1'`)

```json
{
  "enabled": false,
  "allowedScopes": [
    "auto-apply",
    "workflow",
    "cron",
    "health-check",
    "resume-sync",
    "queue-dlq",
    "ats-container",
    "operator-report"
  ],
  "minSeverity": "P1",
  "cooldownSeconds": 1800,
  "timeoutMs": 4000,
  "maxFindings": 6
}
```

- **긴급 중지(Kill Switch)**:
  1. D1/API: `PUT /job/api/config`로 `t3_defect_webhook_v1.enabled = false` 적용.
  2. T3 Code: `schedule_task(scheduledTaskId=..., enabled=false)`로 수신기 일시 중지.

## 3. 쓰레드·워크트리 자동정리 (`youtube` 패턴 적용)

1. **T3 프로젝트 기본 설정**:
   - `defaultThreadEnvMode: "worktree"` (매 웹훅 실행마다 격리 워크트리 자동 생성)
   - `worktree-setup` (`~/.agents/t3-action setup`, `runOnWorktreeCreate: true`)
   - `worktree-clean` (`~/.agents/t3-action settle-clean`, `runOnSettle: true` — 정착 즉시 `node_modules`/`.wrangler`/캐시 회수)
2. **웹훅 스레드 자동 정착 계약**:
   - 모든 T3 웹훅 스레드는 노이즈·중복·WIP 초과·Tier 1 복구·PR 생성·외부 차단(`blocked-external`) 등 **모든 종료 경로 직전** `t3_thread_organize(action="settle")`를 호출한다.
3. **정착·병합 워크트리 GC CLI (`tools/scripts/ops/worktree_gc.py`)**:
   - 기본 `--dry-run` 읽기 전용, 루트·현재 CWD·`/proc` 활성 프로세스·dirty·열린 PR·`gh` 오류 시 자동 보호.
   - 명령 예시:
     ```bash
     npm run ops:worktree-gc -- --dry-run --reclaim-settled-harness --json
     npm run ops:worktree-gc -- --apply --reclaim-settled-harness --harness-min-age-hours 1 --fetch
     npm run ops:worktree-gc -- --apply --include-harness-dirs --merged-pr-only --min-age-hours 0.5 --fetch
     ```
