# Slack Integration Guide

The `job-dashboard` runtime (`apps/job-dashboard/src/services/notifications.js`) sends all workflow,
health, public/big-tech posting, daily report, and JobKorea 2FA notifications to Slack.

## Supported Delivery Modes

1. **Slack Bot API (preferred when configured)**:
   - `SLACK_BOT_TOKEN` (`chat:write` scope)
   - `SLACK_CHANNEL_ID` (target channel ID)
   - Posts to `https://slack.com/api/chat.postMessage` with `mrkdwn` and Block Kit payloads.
2. **Slack Incoming Webhook**:
   - `SLACK_WEBHOOK_URL` (`https://hooks.slack.com/services/...`)
   - Fallback when Bot API credentials are not configured.

## Optional Interactive / Command Verification

- **Webhook endpoint**: `POST https://resume.jclee.me/job/api/webhooks/slack`
- `SLACK_SIGNING_SECRET`: verifies `X-Slack-Signature` (`v0`) and `X-Slack-Request-Timestamp`
  within a 300-second window in `apps/job-dashboard/src/handlers/slack-webhook-handler.js` (CSRF-exempt; fail-closed 503 if unset).
- `SLACK_CHANNEL_ID`: required (fail-closed 503 if unset) so interactive button approvals and slash commands only execute from the configured channel.

## Verification

- Health check endpoint: `GET /job/api/health/notifications` (`checks.slackAPI.healthy`)
- Queue consumer: `apps/job-dashboard/src/queues/notification-consumer.js` (`notifications` queue,
  with DLQ retry handling in `notification-dlq-handler.js`)
