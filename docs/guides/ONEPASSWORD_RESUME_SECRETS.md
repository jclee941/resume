# 1Password Resume Secret Integration

Resume automation secrets are owned by the `homelab` vault item named `resume`.
Tracked files contain only `op://` references; real values must never be written
to `.env`, logs, commits, or shell history.

## Current 1Password fields

The committed `.env.1password.example` references only fields currently present
on the `homelab/resume` item:

- `wanted/email`
- `WANTED_PASSWORD`
- `wanted/oneid_client_id`
- `wanted/resume_id`
- `jobkorea/username`
- `jobkorea/email`
- `jobkorea/password`
- `JOBKOREA_RNO`
- `remember/email`
- `remember/password`
- `remember/device_id` (the fixed `_remember_device_id` the Worker logs in with, so
  Remember sees one device instead of a new one per login)
- `remember/browser_api_token` (a Cloudflare API token with Browser Run Write, used to reach
  Remember through the Browser Rendering REST API; the account id reuses `CLOUDFLARE_ACCOUNT_ID`)
- `skcareers/email`
- `skcareers/password`
- `SLACK_WEBHOOK_URL` (Incoming Webhook URL for Slack notifications)
- `DATA_GO_KR_API_KEY` (public-data portal service key for Cleaneye `openApiEmployInfo`)
- `CLOUDFLARE_ACCOUNT_ID`
- `CLOUDFLARE_API_KEY`
- `CLOUDFLARE_EMAIL`

## Optional fields to add when needed

Create these fields on the `homelab/resume` item when the matching integration is
enabled:

- `SLACK_BOT_TOKEN` (Slack Bot OAuth token with `chat:write`, alternative/preferred with `SLACK_CHANNEL_ID`)
- `SLACK_CHANNEL_ID` (target Slack channel ID for Bot API posts)
- `SLACK_SIGNING_SECRET` (optional Slack signing secret for interactive callbacks/slash commands)
- `WANTED_COOKIES`
- `JOBKOREA_COOKIES`
- `ADMIN_TOKEN`
- `LITELLM_API_KEY` (dedicated LiteLLM virtual key for `https://gateway.jclee.me/v1`)
- `AUTOMATION_WEBHOOK_SECRET`
- `CLOUDFLARE_API_TOKEN`

Cloudflare deploys should prefer `CLOUDFLARE_API_TOKEN`. The legacy
`CLOUDFLARE_API_KEY` and `CLOUDFLARE_EMAIL` fields remain only for migration and
must be rotated if Cloudflare rejects them.

## Bootstrap references

```bash
cp .env.1password.example .env.1password
```

Do not replace the `op://` references with plaintext. `.env.1password` is local
and ignored; `.env.1password.example` is the committed template.

## Run commands with resolved secrets

The native SDK runner supports service-account tokens for automation and
desktop-app prompt auth for local operator workflows. The CLI fallback remains
`op:run`.

For service-account auth, set `OP_SERVICE_ACCOUNT_TOKEN` in the parent
environment. The native runner fails before launching the child process if the
token is missing:

```bash
npm run op:native:run -- --auth service-account \
  --env-file ../../.env.1password -- \
  <command>
```

For desktop-app auth, pass the 1Password account name or account UUID shown in
the desktop app:

```bash
npm run op:native:run -- --auth desktop --account "<account-name-or-uuid>" \
  --env-file ../../.env.1password -- \
  <command>
```

The native runner resolves `op://` references through the 1Password Go SDK,
injects values into the child process environment, and does not print secret
values.

### CLI fallback

Sign in to 1Password CLI first:

```bash
op signin
```

Then run any command through the secret-safe runner:

```bash
npm run op:run -- --env-file ../../.env.1password -- \
  <command>
```

The CLI runner resolves references with `op read`, injects values into the child
process environment, and does not print secret values.

## Upload or rotate values

Use the 1Password desktop app or CLI after `op signin` to create or update fields
on `homelab/resume`. Avoid commands that put plaintext values in shell history.

If supported values already exist in a local env file, seed them without printing
plaintext values:

```bash
npm run op:seed:resume -- --env-file ../../.env
```

The seeder only accepts the field names listed above, skips empty values and
existing `op://` references, and writes each value into the `homelab/resume`
item. After a successful seed, remove local plaintext env files that are no
longer needed.

## Verification

These checks should pass without revealing values:

```bash
rg -n "op://homelab/resume" .env.1password.example docs/guides/ONEPASSWORD_RESUME_SECRETS.md

tmp="$(mktemp)"
printf '%s\n' 'WANTED_EMAIL=op://homelab/resume/WANTED_EMAIL' > "$tmp"

npm run op:run -- --env-file "$tmp" -- \
  node -e "console.log(process.env.WANTED_EMAIL ? 'WANTED_EMAIL loaded' : 'missing')"

npm run op:native:run -- --auth service-account --env-file "$tmp" -- \
  node -e "console.log(process.env.WANTED_EMAIL ? 'WANTED_EMAIL loaded' : 'missing')"

rm -f "$tmp"
```

If the CLI runner reports `You are not currently signed in`, run `op signin` and
retry. If the native runner reports a missing service-account token, set
`OP_SERVICE_ACCOUNT_TOKEN` in the parent environment or use desktop auth.
