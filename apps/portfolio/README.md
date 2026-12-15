# Resume Portfolio

Cloudflare Worker portfolio for <https://resume.jclee.me>.

## Build

```bash
npm run build
```

From `apps/portfolio/`, `node generate-worker.js` (delegating to
`lib/build-orchestrator.js`) compiles `worker.js`, the single-file portfolio
Worker consumed by [`entry.js`](entry.js) alongside the in-process
`apps/job-dashboard/src/index.js` runtime
([ADR 0009](../../docs/adr/0009-single-worker-consolidation.md)). It also
copies the generated Korean summary and public full CV, English résumé and Japanese work history to
`assets/resume.pdf`, `assets/resume-full.pdf`, `assets/resume-en.pdf` and `assets/resume-ja.pdf`.
The long public CV uses `resume_full_public.pdf`. Generate it with
`go -C tools/scripts run ./build/pdf-generator public-full` before the Worker build.
The application copy `resume_full.pdf` stays outside the public asset pipeline.
Never edit `worker.js` or generated `data*.json` files directly.

[`entry.js`](entry.js) exports the merged Worker handlers (`fetch`, `scheduled`,
`queue`, `email`) as well as the six Workflows and `BrowserSessionDO` configured
in the root [`wrangler.jsonc`](../../wrangler.jsonc).

## Development

```bash
npm run dev
npm run build
```

`npm run dev` runs Wrangler locally against `wrangler.jsonc`. Both commands run
from the repository root.

## Design & Security

- Clean dark-neutral professional layout (`#5aa9b8` accent) with Inter and
  IBM Plex Mono fonts
- Per-response dynamic CSP `nonce` with `'strict-dynamic'` and build-time
  `<style>` SHA-256 hashes; `sw.js` never caches nonce-bearing HTML responses

## Sections

- hero
- about
- cover-letter
- experience / resume
- certifications
- projects (case studies and architecture flows)
- skills (interactive domain cards and radar)
- operated
- contact

## Styling

CSS lives in `src/styles/` imported through `main.css`, organized across focused
modules including `variables.css`, `variables-components.css`, `base.css`,
`layout.css`, `surfaces.css`, `hero.css`, `hero-layout.css`, `hero-proof.css`,
`about.css`, `cover-letter*.css`, `timeline*.css`, `credential-cards.css`,
`project-*.css`, `skill-*.css`, `recruiter-*.css`, `operated.css`, `contact.css`,
`accessibility.css`, and `print.css`.

## Data Flow

Materialized SSoT sources (`resume_data{,_en,_ja}.json`, `web-data-overrides.json`)
feed `npm run sync:data` to produce `data.json`, `data_en.json`, and
`data_ja.json`. The Worker build injects localized placeholders via
`lib/cards/` and `lib/hero-content.js`, while `apps/portfolio/lib/hero-content-data.js`
stays out of Git under ADR 0011.

## Notes

- Keep source edits in SSoT data, HTML templates, and modular JS/CSS inputs.
- Never edit generated `worker.js`, `data*.json`, or `index*.html` outputs directly.
