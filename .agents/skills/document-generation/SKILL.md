---
name: document-generation
description: >-
  Generates and visually verifies A4 resume PDFs, compact technical PDFs, and TA
  PPTX decks from Markdown sources. Use when rendering resume PDFs, rebuilding
  portfolio download assets, building technical variants, or generating slide
  presentations.
---

# Document Generation & Visual QA

Compiles Markdown resume and technical documents into PDFs with Go + Pandoc
(`tools/scripts/build/pdf-generator`), builds PPTX slide decks, and strips image
EXIF metadata.

## Commands

- Build standard resume PDFs (`master` -> `resume_final.pdf`, `full` -> `resume_full.pdf`):

  ```bash
  npm run sync:pdf
  ```

- Build a specific variant from `tools/scripts/build/pdf-generator/catalog.go`:

  ```bash
  go -C tools/scripts run ./build/pdf-generator <variant>
  ```

  Supported resume keys: `master`, `final`, `full`, `toss`, `general`,
  `technical`, `security`, `short`, `nextfin`, `hyundaicapital`, `coupang`,
  `musinsa`.

  Supported compact technical docs: `nextrade_arch`, `nextrade_dr`,
  `nextrade_soc`.

- Build presentation PPTX decks (`tools/scripts/build/generate_ta_pptx.py`):

  ```bash
  npm run sync:pptx
  ```

- Build data + PDF + PPTX together, or strip EXIF metadata from portfolio images:

  ```bash
  npm run sync:all
  npm run strip-exif
  ```

- Copy `resume_final.pdf` and `resume_full.pdf` to
  `apps/portfolio/assets/resume{,-full}.pdf` and update the Worker bundle:

  ```bash
  npm run build
  ```

## Visual & Content Verification

Always inspect generated PDFs before publishing or attaching to an application:

1. Check page count and A4 paper dimensions (`595.28 x 841.89 pts`):

   ```bash
   pdfinfo apps/portfolio/assets/resume.pdf
   pdfinfo apps/portfolio/assets/resume-full.pdf
   ```

2. Render PNG previews into `/tmp/` and inspect page balance and typography:

   ```bash
   mkdir -p /tmp/pdf-qa && pdftoppm -png -r 150 apps/portfolio/assets/resume.pdf /tmp/pdf-qa/page
   ```

3. Extract text to verify updated entries and zero unwanted tokens, then remove `/tmp/pdf-qa`:

   ```bash
   pdftotext apps/portfolio/assets/resume.pdf - | head -n 40
   rm -rf /tmp/pdf-qa
   ```
