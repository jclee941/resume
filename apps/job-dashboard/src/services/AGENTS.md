# SERVICES KNOWLEDGE BASE

**Generated:** 2026-11-16
**Commit:** `ebccda00`
**Branch:** `master`

## OVERVIEW

Dashboard integrations for authentication, platform sessions, resume/history sync, and notifications.

Scope reason: score 7; retained integration and persistence domain.

## STRUCTURE

```text
services/
  application-history/    Adapters, timestamps, repository, sync orchestration
  bigtech-jobs/           Fetch-only collectors behind the `BIGTECH_COLLECTORS` registry
  llm/                    LiteLLM client, resume context loader, job screening, and ATS form planning
  notification/           Singular compatibility export barrel
  notifications/          Delivery, formatting, history, Slack actions
  public-jobs/            Public-sector posting collection into job_search_results
  remember/               Login, search, apply, Browser Rendering REST
  resume-platform-sync/   Platform-specific resume editors and dispatch
  skcareers/              Login and resume editor/save helpers
  t3-defect-webhook/      Signed outbound T3 Code defect webhook client, contract, and fail-open dispatch
  rate-limiter/           Tests of shared limiter behavior; no service implementation
  __tests__/              Service integration tests
```

## WHERE TO LOOK

| Task                   | Location                                  | Notes                                                    |
| ---------------------- | ----------------------------------------- | -------------------------------------------------------- |
| Auth and replay policy | `auth.js`, `auth-webhook-signature.js`    | Session tokens, HMAC, nonces                             |
| Config                 | `config.js`                               | Persistent dashboard configuration                       |
| Browser lifecycle      | `browser-session.js`                      | Acquire/release through `BROWSER_SESSION` Durable Object |
| Session storage        | `platform-session.js`                     | Encrypted KV values under platform keys                  |
| Request filtering      | `jobkorea-request-filter.js`              | Avoid slow third-party browser traffic                   |
| Notification facade    | `notifications.js`                        | Handler and queue imports target this facade             |
| Platform dispatch      | `resume-platform-sync/index.js`           | Supported sync list and structured outcomes              |
| Remember history       | `application-history/remember-adapter.js` | Timestamp-based application progress mapping             |
| JobKorea editor        | `resume-platform-sync/jobkorea-editor.js` | Browser-local login, form sections, photo preservation   |

## CONVENTIONS

- Sync covers Wanted, JobKorea, SK Careers, and Remember; unsupported platforms return explicit outcomes.
- Remember uses Browser Rendering REST because Worker and binding egress are blocked by its WAF.
- Keep application-history adapters separate from the idempotent repository and sync orchestration.
- Preserve exact application timestamps through platform-specific normalization.
- Remember derives progress from timestamps, not its unchanged `application.status` field.
- Remember precedence: withdrawn, rejected, offer, in_progress, viewed, then applied.
- History insert conflicts retry as guarded updates; concurrent status changes must survive.
- Keep session encryption and expiry in `platform-session.js`, not individual clients.
- Big-tech collectors take `(fetcher, { today, budget })`; callers own persistence and notification.
- `notification/index.js` is a compatibility re-export; consumers should use `notifications.js`.
- `withJobKoreaEditor` accepts `login` and invokes it inside the borrowed editor browser.
- Use the injected `jobkoreaLogin` from callers; stored `auth:jobkorea` cookies are not portable.

## ANTI-PATTERNS

- Do not make services import route modules or request handlers.
- Do not treat a failed platform sync as a successful empty result.
- Do not restore a token-bucket implementation in the test-only `rate-limiter/` directory.
- Do not discard a concurrent history update merely to avoid an insert conflict.
- Do not infer successful JobKorea authentication from a stored KV session alone.

Parent: [../AGENTS.md](../AGENTS.md)
