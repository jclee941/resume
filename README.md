# Resume Portfolio & Job Automation

다국어(`KO` · `EN` · `JA`) SSoT 이력서 포트폴리오, 공공기관·빅테크 IT/보안 채용 공고 수집·알림, 멀티 플랫폼 이력서 동기화, 원격 MCP 서버(`/job/mcp`)를 **단일 Cloudflare Worker** 안에서 실행하는 모노레포입니다([ADR 0009](docs/adr/0009-single-worker-consolidation.md)).

개인 이력서 원본과 지원 서류는 Git 저장소에 두지 않고 Cloudflare D1 콘텐츠 팩([ADR 0011](docs/adr/0011-content-pack-in-d1.md))으로 분리되어 있어, 누구나 저장소를 포크해 픽스처로 즉시 체험하거나 자신의 Cloudflare 계정에 직접 배포해 활용할 수 있습니다.

**[라이브 포트폴리오](https://resume.jclee.me)** · **[영문](https://resume.jclee.me/en)** · **[일문](https://resume.jclee.me/ja)** · **[이력서 PDF](https://resume.jclee.me/resume-full.pdf)**

[주요 기능](#주요-기능) · [에이전트 스킬](#에이전트-스킬) · [1분 로컬 체험](#1분-로컬-체험) · [내 Cloudflare 계정에 배포하기](#내-cloudflare-계정에-배포하기) · [원하는 기능만 활용하기](#원하는-기능만-활용하기) · [자동화 스케줄 및 구조](#자동화-스케줄-및-구조) · [개발자·검증 안내](#개발자검증-안내)

---

## 주요 기능

| 영역                                  | 동작 방식                                                                                                                                       | 주요 진입점                                                                      |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| **다국어 SSoT 포트폴리오**            | 단일 JSON 원본에서 한국어·영어·일본어 페이지, 동적 CSP Nonce, Worker 번들을 빌드 타임에 생성(Zero Runtime I/O, `sw.js` HTML 비캐시)             | [`apps/portfolio/`](apps/portfolio/)                                             |
| **이력서 PDF · PPTX 문서 생성**       | Go + Pandoc A4 이력서(`master`/`full`/직무·기업별 변형) 및 컴팩트 기술 문서 PDF, TA PPTX 덱 생성, 이미지 EXIF 제거                              | [`tools/scripts/build/`](tools/scripts/build/)                                   |
| **D1 콘텐츠 팩 · 유출 가드**          | 개인 원본·지원 서류를 Git 밖 Cloudflare D1 `content_files`로 분리([ADR 0011](docs/adr/0011-content-pack-in-d1.md)), staged/tracked 유출 검사    | [`tools/scripts/content/`](tools/scripts/content/)                               |
| **공공·빅테크 공고 수집 & 알림**      | 공공 3곳(잡알리오·클린아이 Open API·나라일터) + 빅테크 5곳(Amazon·LINE·NAVER·당근·카카오 공동체) IT/보안 공고를 D1에 적재하고 텔레그램 큐 발송  | [`public-jobs/`](apps/job-dashboard/src/services/public-jobs/)                   |
| **멀티 플랫폼 이력서·세션 동기화**    | `ResumeSyncWorkflow`가 마스터 이력서를 Wanted·JobKorea·SK Careers·Remember에 동기화하고, Worker `email()` 핸들러가 JobKorea 2FA 인증코드를 수신 | [`resume-platform-sync/`](apps/job-dashboard/src/services/resume-platform-sync/) |
| **지원 관리 · 자동지원 · 해외 ATS**   | `/job/*` 대시보드, 승인/중복/비활성 게이트가 적용된 `ApplicationWorkflow`, `BrowserSessionDO`, 로컬 해외 ATS 드라이런(`foreign-apply:dry-run`)  | [`apps/job-dashboard/`](apps/job-dashboard/)                                     |
| **원격 무상태 MCP 서버 (`/job/mcp`)** | Bearer `$ADMIN_TOKEN` + Fail-closed 레이트 리밋 기반 JSON-RPC MCP 서버(조회 12종·실행 8종, 총 20개 도구, in-process 라우터 연동)                | [`apps/job-dashboard/src/mcp/`](apps/job-dashboard/src/mcp/)                     |
| **데이터 보강 · 1Password · CI**      | GitHub/AI/지원기록 기반 제안 생성(`enrich:*`), 1Password Go SDK(`op:native:run`), OpenAPI·아키텍처 거버넌스·Workers Builds 배포 검증            | [`tools/scripts/`](tools/scripts/) · [`.github/`](.github/)                      |

---

## 에이전트 스킬

저장소의 모든 기능과 지원 워크플로는 [`.agents/skills/`](.agents/skills/) 아래 워크스페이스 스킬로 구현되어 있습니다.

| 스킬                                                                               | 다루는 기능 및 워크플로                                                           |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| [`portfolio-ssot-build`](.agents/skills/portfolio-ssot-build/SKILL.md)             | 다국어 SSoT 수정, 스키마·결정적 동기화 검증, Worker 번들 빌드                     |
| [`document-generation`](.agents/skills/document-generation/SKILL.md)               | 이력서·기술 문서 PDF(`sync:pdf`), TA PPTX(`sync:pptx`), EXIF 제거 및 시각 QA      |
| [`content-pack-d1`](.agents/skills/content-pack-d1/SKILL.md)                       | D1 `content_files` pull/push/status, `resumes` 마스터 동기화, `content:guard`     |
| [`job-discovery-and-alerts`](.agents/skills/job-discovery-and-alerts/SKILL.md)     | `JobCrawlingWorkflow`, 공공·빅테크 수집기, 시간별 크론, 텔레그램 알림             |
| [`resume-platform-sync`](.agents/skills/resume-platform-sync/SKILL.md)             | `ResumeSyncWorkflow`, Wanted/JobKorea/Remember 동기화, `email()` 2FA 수신         |
| [`job-application-playbook`](.agents/skills/job-application-playbook/SKILL.md)     | 수동·브라우저 지원 전체 절차(중복/게이트 확인, 맞춤 PDF, 포털 접수, D1·팩 기록)   |
| [`auto-apply-workflows`](.agents/skills/auto-apply-workflows/SKILL.md)             | `ApplicationWorkflow`, 승인 게이트, 큐/DLQ, `BrowserSessionDO`, 해외 ATS 드라이런 |
| [`job-mcp-server`](.agents/skills/job-mcp-server/SKILL.md)                         | `POST /job/mcp` 인증, 20개 Read/Write 도구 카탈로그, JSON-RPC 검증                |
| [`data-enrichment-proposals`](.agents/skills/data-enrichment-proposals/SKILL.md)   | `enrich:*`, `sync:proposals`, `automate:ssot`, `automate:full`                    |
| [`secrets-and-cloudflare-ops`](.agents/skills/secrets-and-cloudflare-ops/SKILL.md) | 1Password SDK(`op:native:run`), `wrangler.jsonc` 단일 권위, Workers Builds 정책   |
| [`quality-ci-release`](.agents/skills/quality-ci-release/SKILL.md)                 | 포맷, 린트, 네이밍·`AGENTS.md` 검증, 타입체크, OpenAPI, 테스트, PR 릴리스         |

---

## 1분 로컬 체험

Cloudflare 계정이나 개인 이력서 없이도 포함된 가짜 픽스처([`tests/fixtures/content-pack/`](tests/fixtures/content-pack/))만으로 전체 Worker를 로컬에서 실행할 수 있습니다. (Node.js 22 이상 필요)

```bash
git clone https://github.com/jclee941/resume.git
cd resume
npm ci
CONTENT_SOURCE=fixtures npm run build
npm run dev
```

실행 후 브라우저에서 확인합니다:

- 한국어·영어·일본어 포트폴리오: <http://localhost:8787>, <http://localhost:8787/en>, <http://localhost:8787/ja>
- 대시보드 UI 및 헬스 체크: <http://localhost:8787/job/>, <http://localhost:8787/job/health>

로컬에서 원격 MCP(`POST http://localhost:8787/job/mcp`)를 테스트하려면 추적되지 않는 `.dev.vars` 파일을 임시로 생성해 사용합니다([MCP 가이드](docs/guides/MCP_SERVER.md)).

```bash
printf 'ADMIN_TOKEN=local-test-token\n' > .dev.vars
```

---

## 내 Cloudflare 계정에 배포하기

본인의 이력서와 채용 자동화 환경을 Cloudflare 계정에 직접 셀프 호스팅하려면 아래 순서대로 설정합니다.

### 1. 포크 및 Cloudflare 리소스 생성

저장소를 포크·클론한 뒤 Wrangler 로그인 상태에서 D1, KV 3개, Queue(DLQ 포함)를 생성합니다.

```bash
npx wrangler login

# D1 데이터베이스
npx wrangler d1 create job-dashboard-db

# KV 네임스페이스 3개 (세션 · 속도 제한 · 웹훅/Nonce)
npx wrangler kv namespace create SESSIONS
npx wrangler kv namespace create RATE_LIMIT_KV
npx wrangler kv namespace create NONCE_KV

# Queues & DLQ
npx wrangler queues create crawl-tasks
npx wrangler queues create crawl-tasks-dlq
npx wrangler queues create notifications
npx wrangler queues create notifications-dlq
```

### 2. `wrangler.jsonc` 본인 계정 ID로 교체

루트 [`wrangler.jsonc`](wrangler.jsonc)의 다음 항목을 자신의 리소스에 맞게 수정합니다.

- `name`, `routes`: 워커 이름과 본인 도메인(또는 `routes` 제거 후 `workers.dev` 사용)
- `d1_databases[0].database_id`: 위에서 발급받은 D1 UUID
- `kv_namespaces[*].id`: `SESSIONS`, `RATE_LIMIT_KV`, `NONCE_KV`의 KV ID
- `vars.RESUME_SYNC_CRON_DRY_RUN`: 이력서 자동 동기화를 시뮬레이션으로만 실행하려면 `"true"`, 실제 반영하려면 `"false"`

### 3. D1 마이그레이션 적용

[`apps/job-dashboard/migrations/`](apps/job-dashboard/migrations/)의 스키마(`0001`~`0008`, `content_files` 테이블 포함)를 원격 D1에 적용합니다.

```bash
npx wrangler d1 migrations apply job-dashboard-db --config wrangler.jsonc --remote
```

### 4. 기능별 Worker 시크릿 설정

필요한 기능에 해당하는 시크릿만 [`wrangler.jsonc`](wrangler.jsonc) 기준 프로덕션 Worker에 등록합니다.

| 목적                                 | 시크릿 이름                                                                                            | 설명                                                                                                                                                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **대시보드·MCP·세션 암호화 (기본)**  | `ENCRYPTION_KEY`, `ADMIN_TOKEN`                                                                        | `ENCRYPTION_KEY`는 32바이트 Base64 키, `ADMIN_TOKEN`은 관리자·MCP 인증 토큰                                                                                                                            |
| **텔레그램 공고/리포트 알림 (선택)** | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`                                                               | 신규 공고·동기화·헬스체크 알림 수신                                                                                                                                                                    |
| **클린아이 Open API (선택)**         | `DATA_GO_KR_API_KEY`                                                                                   | [공공데이터포털(15159757)](https://www.data.go.kr/data/15159757/openapi.do) `openApiEmployInfo` 자동승인 인증키. 설정 시 크론에 `cleaneye`가 자동 포함되며, `CLEANEYE_CRON_ENABLED=false`로 끌 수 있음 |
| **이력서 동기화 · 이력 수집 (선택)** | `WANTED_EMAIL`, `WANTED_PASSWORD`, `WANTED_ONEID_CLIENT_ID`, `JOBKOREA_*`, `REMEMBER_*`, `SKCAREERS_*` | 사용하는 플랫폼 자격 증명만 선택 등록 (전체 목록: [`ONEPASSWORD_RESUME_SECRETS.md`](docs/guides/ONEPASSWORD_RESUME_SECRETS.md))                                                                        |

```bash
npx wrangler secret put ENCRYPTION_KEY --config wrangler.jsonc
npx wrangler secret put ADMIN_TOKEN --config wrangler.jsonc
```

### 5. 이력서 콘텐츠 팩 업로드 및 배포

1. [`tests/fixtures/content-pack/`](tests/fixtures/content-pack/)와 [`resume_schema.json`](packages/data/resumes/master/resume_schema.json)을 참고해 로컬에 본인 이력서·포트폴리오 콘텐츠를 준비합니다(자세한 절차: [콘텐츠 팩 가이드](docs/guides/CONTENT_PACK.md)).
2. Cloudflare 인증 변수를 1Password(`bash -lc 'npm run op:native:run -- --env-file ../../.env.1password --auth service-account -- ...'`) 또는 환경 변수(`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` 또는 `CLOUDFLARE_API_KEY` + `CLOUDFLARE_EMAIL`)로 주입한 뒤 D1에 업로드합니다.

```bash
npm run content:push -- --dry-run
npm run content:push
```

3. Cloudflare Dashboard에서 **Workers Builds**를 포크한 Git 저장소에 연결합니다.
   - Root directory: `/`
   - Build command: `npm run build` (`WORKERS_CI=1` 환경에서 D1 `content_files`를 자동으로 내려받아 번들 생성)
   - Deploy command: `npx wrangler deploy --config wrangler.jsonc`

> GitHub Actions([`.github/workflows/ci.yml`](.github/workflows/ci.yml))는 검증 전용(Read-only `validate` 잡)이며 프로덕션 배포를 수행하지 않습니다.

---

## 원하는 기능만 활용하기

- **정적 다국어 포트폴리오 + PDF 생성만 쓰기**: [`apps/portfolio/`](apps/portfolio/)와 [`packages/data/`](packages/data/) 구조를 참고해 `RESUME_SYNC_CRON_DRY_RUN`·크론 없이 정적 포트폴리오로만 운영할 수 있습니다.
- **공공·빅테크 IT/보안 채용 알림 봇으로만 쓰기**: `JOB_DB`, `NOTIFICATION_QUEUE`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`(클린아이 포함 시 `DATA_GO_KR_API_KEY`)만 설정하면 매일 KST 07:00·13:00·19:00(`22, 04, 10 UTC`)에 신규 IT/보안 공고만 필터링해 텔레그램으로 받아볼 수 있습니다. 수동 트리거는 `POST /job/api/public-jobs/collect`를 호출하면 됩니다.
- **에이전트와 `/job/mcp` 연동하기**: `ADMIN_TOKEN`을 발급받은 뒤 [MCP 가이드](docs/guides/MCP_SERVER.md)의 Claude Code / OpenCode / Codex 설정 예시를 그대로 적용하면 지원 내역 조회, 공고 검색, 워크플로우 실행을 에이전트에서 호출할 수 있습니다.

---

## 자동화 스케줄 및 구조

루트 [`wrangler.jsonc`](wrangler.jsonc)는 두 개의 Cron Trigger와 6개 Workflow, 1개 Durable Object(`BrowserSessionDO`), 2개 Queue 소비자를 등록합니다.

| Cron (UTC)   | KST        | 실행 작업                                                                                                                                  |
| ------------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `0 21 * * *` | 매일 06:00 | Wanted 세션 갱신, 지원 이력 동기화, `ResumeSyncWorkflow`, `CleanupWorkflow`, 조건부 `ApplicationWorkflow`                                  |
| `0 * * * *`  | 매시 정각  | `HealthCheckWorkflow` 매시 실행, 월요일 `00:00 UTC` 주간 리포트(`DailyReportWorkflow`), `22·04·10 UTC`(07·13·19 KST) 공공/빅테크 공고 수집 |

<details>
<summary><strong>기술 구성 · 저장소 지도 · 검증 명령 펼치기</strong></summary>

### 기술 구성

| 역할                     | 사용 기술                                                              |
| ------------------------ | ---------------------------------------------------------------------- |
| 웹 서비스 · Edge 실행    | Cloudflare Workers · Node.js (>=22) · Browser Rendering · Workers AI   |
| 데이터 · 비동기 작업     | Cloudflare D1 · KV · Queues · Workflows · Durable Objects              |
| 코드 · 스키마 · API 계약 | JavaScript (ESM/CJS) · TypeScript (`tsc`) · Zod · OpenAPI              |
| 운영 · 시크릿 · 자동화   | Go · Python · GitHub Actions · Cloudflare Workers Builds · 1Password   |
| 테스트 · 보안 · 품질     | Jest · Node.js Test Runner · Playwright · ESLint · Prettier · gitleaks |

### 검증 명령

```bash
npm run lint                          # ESLint 검사
npm run typecheck                     # 기본 TypeScript 검사
npm run typecheck:strict              # strict allowlist 검사
npm run validate:openapi              # OpenAPI 계약 검증
npm run verify:architecture-governance
npm test                              # Jest, dashboard, schemas, shared, tools, cli, Python, Go
npm run test:e2e                      # Playwright 브라우저 E2E (CI와 별도 실행)
```

### 주요 경로 및 문서

| 살펴볼 내용                                   | 경로                                                                                                                   |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 공개 포트폴리오 · Worker 진입점               | [`apps/portfolio/`](apps/portfolio/)                                                                                   |
| 채용 대시보드 API · 수집기 · 워크플로우 · MCP | [`apps/job-dashboard/`](apps/job-dashboard/)                                                                           |
| 공유 타입 · 스키마 · OpenAPI · 공용 유틸      | [`packages/`](packages/)                                                                                               |
| 콘텐츠 팩 도구 · 빌드 · 검증 스크립트         | [`tools/`](tools/)                                                                                                     |
| 아키텍처 · 운영 가이드 · ADR 목록             | [`docs/README.md`](docs/README.md) · [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)                                    |
| 저장소 전체 규칙 및 서브트리 가이드           | [`AGENTS.md`](AGENTS.md)                                                                                               |
| 빠른 시작 · 기여 가이드 · 변경 이력           | [`QUICK_START.md`](docs/guides/QUICK_START.md) · [`CONTRIBUTING.md`](CONTRIBUTING.md) · [`CHANGELOG.md`](CHANGELOG.md) |

</details>

---

[MIT License](LICENSE) · 문의: [resume.jclee.me/#contact](https://resume.jclee.me/#contact)
