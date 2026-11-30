---
name: job-application-playbook
description: >-
  Executes end-to-end manual or browser-assisted job applications including
  historical/duplicate gate checks, tailored Markdown and A4 PDF packet authoring,
  official portal submission, D1 tracking, and D1 content-pack push. Use when the
  user asks to apply to a specific company or role.
---

# Job Application Playbook (Manual & Browser-Assisted)

Runs an end-to-end tailored application while enforcing repository accuracy,
deduplication, privacy, and approval gates.

## Safety & Eligibility Gates

Never bypass any of the following before preparing or submitting:

1. **Duplicate & historical company check**: Query D1 `applications` and check
   materialized folders under `packages/data/resumes/applications/` and
   `applications/` using normalized company names (`duplicate-company.js` logic)
   to prevent duplicate or conflicting submissions.
2. **Disabled-platform gate**: Respect platform status controls (`Saramin` is
   disabled in `apps/job-dashboard/src/handlers/auto-apply/constants.js`).
3. **Human confirmation & anti-bot gate**: Obtain explicit user confirmation on
   target roles, start dates, and total experience before final submission. Stop
   and hand back to the user if any CAPTCHA, phone verification, or anti-bot
   challenge appears.

## End-to-End Steps

1. **Fetch & inspect postings**: Read live job description, requirements,
   subsidiary/team scope, and required questions on the target portal.
2. **Author tailored resume packet**: Create `applications/<company-role-slug>/resume.md`
   grounded strictly in verified SSoT facts tailored to the posting's keywords
   (zero fabricated skills, zero percentages/ratios/performance metrics).
3. **Generate & visually QA PDF**:

   ```bash
   pandoc applications/<slug>/resume.md -o applications/<slug>/<candidate>_<company>_<role>.pdf \
     --pdf-engine=xelatex -V mainfont="Noto Sans CJK KR" -V papersize=a4
   pdfinfo applications/<slug>/*.pdf
   pdftoppm -png -r 150 applications/<slug>/<file>.pdf /tmp/app-pdf-qa/page
   ```

   Inspect every rendered PNG page for typography and clean page breaks, then
   delete `/tmp/app-pdf-qa`.

4. **Fill portal form & verify inputs**:
   - Align career dates and total tenure cleanly to user policy (for example,
     monthly start-date basis when requested).
   - Check required privacy/consent boxes; leave optional sensitive-info consents
     unchecked unless explicitly instructed.
   - Upload the verified PDF packet and submit only after confirming every field.
   - Capture the confirmation screen (`complete` URL/text) before closing the tab.
5. **Record in live D1 & push packet**:
   - Insert/update `applications` and `application_timeline` rows in D1
     `job-dashboard-db` (via `POST /job/api/applications`, MCP, or `wrangler d1 execute --remote`),
     then verify with a `SELECT` query.
   - Run `content:push` via `content-pack-d1` so the new packet is stored in D1
     `content_files`, and clean up temporary `/tmp/*` files and preview tabs.
