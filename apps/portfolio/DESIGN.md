# Portfolio Design System

## Table of Contents

- [Atmosphere & Identity](#1-atmosphere--identity)
- [Color](#2-color)
- [Typography](#3-typography)
- [Spacing & Layout](#4-spacing--layout)
- [Components](#5-components)
- [Motion & Interaction](#6-motion--interaction)
- [Depth & Surface](#7-depth--surface)
- [Accessibility Constraints](#8-accessibility-constraints)
- [CSS Architecture](#9-css-architecture)
- [Accepted Debt](#10-accepted-debt)
- [Template Size Exception](#11-template-size-exception)

## 1. Atmosphere & Identity

A quiet security command center: dark, precise, and evidence-first. The signature is
operational glass: restrained charcoal surfaces, cyan status light, mono labels on Latin
technical tokens, and compact proof blocks that read like reviewed incident notes rather
than marketing cards. Three moments carry the identity: the hero shell with its faint
operations grid, the mono section index (`01`, `02`, ...) in front of every section title,
and the single left rail that runs through the career timeline.

## 2. Color

### Palette

The site is dark-only. `color-scheme: dark` is declared on `:root`; there is no light theme.

| Role           | Token                   | Value     | Usage                                 |
| -------------- | ----------------------- | --------- | ------------------------------------- |
| Surface/page   | `--bg-primary`          | `#0f1115` | Page background, inset wells          |
| Surface/band   | `--bg-secondary`        | `#15181e` | Header band, ghost buttons            |
| Surface/card   | `--bg-card`             | `#171a21` | Cards and proof blocks                |
| Surface/raised | `--bg-tertiary`         | `#1b1f27` | Hover and nested raised surfaces      |
| Text/primary   | `--text-primary`        | `#e7e9ee` | Headlines and important copy          |
| Text/secondary | `--text-secondary`      | `#aab1bd` | Body copy and descriptions            |
| Text/muted     | `--text-muted`          | `#8b94a3` | Metadata and secondary links          |
| Text/inverse   | `--text-inverse`        | `#0f1115` | Text on accent fills                  |
| Accent/primary | `--color-accent`        | `#5aa9b8` | Links, focus, primary action fill     |
| Accent/light   | `--color-accent-light`  | `#86c7d2` | Primary hover fill                    |
| Accent/strong  | `--color-accent-strong` | `#9bd8e1` | High-emphasis labels on dark surfaces |
| Accent/dark    | `--color-accent-dark`   | `#3f8290` | Rail gradient end                     |
| Accent/deep    | `--color-accent-deep`   | `#2c6470` | Skip link fill                        |
| Status/success | `--color-success`       | `#79b88a` | Positive proof markers, operate phase |
| Status/warning | `--color-warning`       | `#d8b568` | Stabilize phase                       |
| Status/error   | `--color-error`         | `#e07a86` | Error states                          |
| Border/default | `--border-primary`      | `#262a33` | Dividers and card outlines            |
| Border/strong  | `--border-secondary`    | `#333845` | Active language, ghost button edges   |
| Border/subtle  | `--border-subtle`       | 10% text  | Card edge over translucent surfaces   |

RGB channel tokens (`--bg-primary-rgb`, `--bg-secondary-rgb`, `--bg-card-rgb`,
`--color-accent-rgb`, `--color-success-rgb`, `--color-warning-rgb`) exist only to build
alpha variants; every channel token that is referenced is defined.

### Accent washes (state ramp)

One ink at stepped alphas encodes interaction state. No second accent hue exists.

| Token                | Alpha | Usage                                       |
| -------------------- | ----- | ------------------------------------------- |
| `--accent-wash-1`    | 0.05  | Resting tint on evidence surfaces           |
| `--accent-wash-2`    | 0.09  | Hover wash on interactive surfaces          |
| `--accent-wash-3`    | 0.14  | Pressed/selected wash, badge fills          |
| `--accent-line-soft` | 0.18  | Resting accent edge (badges, rails)         |
| `--accent-line`      | 0.36  | Edge of static accent markers (index nodes) |

### Rules

- Accent is functional: primary action, focus, current state, evidence markers.
- Browser chrome matches the page: the `theme-color` meta tag in every shell and the
  `theme_color` and `background_color` of both web manifests equal `--bg-primary` (`#0f1115`).
- Status colors stay muted, always pair with a text label, and never compete with accent.
- Raw technology brand colors (`--tag-*`) are allowed only inside project technology tags.
- State is never a colored border on a rounded surface. Hover and selection use the wash
  ramp with the neutral `--border-control` edge, and selection adds a glyph. The
  focus-visible ring is the only colored edge.
- Control edges: `--border-control` keeps every edge that identifies a control or its state at
  3:1 or more against the surfaces it sits on; decorative card hairlines stay `--border-subtle`.
- Fill tokens: `--state-hover-fill` and `--state-pressed-fill` layer those washes over a
  control's own surface as a background image, so glass and opaque controls stay opaque.
- State recipe: `--state-hover-bg` and `--state-hover-border` on hover, which only pointer
  devices get (`@media (hover: hover)`), the same pair on keyboard focus beside the focus ring,
  and `--state-pressed-bg` on `:active` with no transition so a press shows in the same frame.

## 3. Typography

### Scale

| Level   | Size                   | Weight            | Line Height         | Tracking             | Usage                    |
| ------- | ---------------------- | ----------------- | ------------------- | -------------------- | ------------------------ |
| Display | `--text-7xl`           | `--font-bold`     | `--leading-none`    | `--tracking-display` | Hero name                |
| H1      | `--text-5xl`           | `--font-semibold` | `--leading-tight`   | `--tracking-tight`   | Reserved                 |
| H2      | `--text-3xl`           | `--font-semibold` | `--leading-tight`   | `--tracking-tight`   | Section titles           |
| H3      | `--text-xl`            | `--font-semibold` | `--leading-snug`    | `--tracking-normal`  | Card and dialog headings |
| Body/lg | `--text-2xl`           | `--font-medium`   | `--leading-snug`    | `--tracking-normal`  | Hero value sentence      |
| Body    | `--text-prose`         | `--font-normal`   | `--leading-relaxed` | `--tracking-normal`  | Main copy                |
| Body/sm | `--text-prose-compact` | `--font-normal`   | `--leading-relaxed` | `--tracking-normal`  | Card and dialog prose    |
| Support | `--text-support`       | `--font-normal`   | `--leading-relaxed` | `--tracking-normal`  | Secondary lines          |
| Label   | `--text-xs`            | `--font-medium`   | `--leading-snug`    | `--tracking-label`   | Eyebrows, metadata       |

`--text-xs` never renders below 12px and body text never goes below `--text-sm`. The reading
roles follow the desktop scale (`--text-base`, `--text-sm`, `--text-sm`) and rise to 17px, 17px
and 15px at 640px and below, so phone prose meets the 17/15 reading floor while labels and
metadata keep `--text-xs`/`--text-sm`.

### Font stacks

- `--font-sans`: Inter, then the platform Latin UI faces, then `--font-cjk`, then
  `system-ui`. `--font-cjk` is Korean-first on `ko`/`en` pages (Apple SD Gothic Neo,
  Noto Sans KR, Malgun Gothic) and Japanese-first on `ja` pages (Hiragino Sans,
  Noto Sans JP, Yu Gothic UI, Meiryo) so kanji never render with Korean glyph shapes.
- `--font-mono`: IBM Plex Mono for Latin technical tokens only: dates, periods, step
  indices, tech stacks, versions, paths, prompts.
- `--font-label`: the face for eyebrows, chips, badges and buttons that can carry
  localized copy. Mono with `--tracking-label: 0.04em` on English pages; `--font-sans`
  with zero tracking on Korean and Japanese pages. Monospaced Hangul/Kana would render
  with full-cell word gaps, which reads as broken spacing.
- **Loading**: the shells preload Inter 400/700 and IBM Plex Mono 400/500/700, and every
  `@font-face` uses `font-display: swap`. With `optional`, a first visit over the network
  missed the short block period and rendered the whole page in the platform fallback.

### Rules

- Mono is never applied to an element whose text can be Korean or Japanese; use
  `--font-label` instead.
- Korean copy keeps word grouping (`word-break: keep-all`, `auto-phrase` where supported)
  and Japanese keeps kinsoku (`line-break: strict`); `cjk-typography.css` owns both.
- Headlines use `text-wrap: balance`; paragraphs use `text-wrap: pretty`.
- Build-time line-break helpers (`lib/cards/text-breaks.js`) keep phrases whole without
  changing the text: Korean pairs that read as one unit (modifier + bound noun, 수 + 있다/없다,
  -아/-어 verb + auxiliary, -고 있다, a one-syllable determiner + its noun, a credential + its
  grade) are joined with no-break spaces in the cover letter, About bullets, hero chips and
  certification names; short Latin hyphenated tokens (NSX-T) never break at the hyphen.

## 4. Spacing & Layout

### Base unit

All spacing derives from a base of 4px (`--space-1` 0.25rem through `--space-24` 6rem).
`--space-0` and `--space-32` do not exist.

### Page frame

- `.page-shell` is centered at every width: `width: min(100% - 2 * var(--gutter),
var(--container-max))`, `margin-inline: auto`. `--gutter` is `clamp(1rem, 4vw, 2rem)`.
- `--container-max` is 1040px and 1120px from 1440px viewports.
- The site header is sticky from 769px with a full-bleed translucent band; on smaller
  widths it scrolls with the page so the mobile action bar keeps the viewport.
- Sections are separated by `--section-gap` and a 1px `--border-primary` divider.
- Breakpoints: 480px, 640px, 768px, 1024px, 1440px.

### Rules

- Use CSS Grid for mixed proof/detail layouts; every grid track is `minmax(0, 1fr)`.
  The base reset sets `grid-auto-columns: minmax(0, 1fr)`, so single-column stacks
  never widen to the longest unbreakable CJK phrase or URL they contain.
- Mobile is one readable column with no horizontal scroll of primary content at 320px.
- About-grid text wraps long technology sequences at 320px without widening either
  column; soft breaks follow middle-dot separators.

### Layout lines

- Layout: lab section (`#lab`) - three unrelated tools would triple the section height -> tab
  strip over one panel
  (https://github.com/changeroa/StyleGallery/blob/main/patterns/in-line-grouping/tab-strip.md);
  scroll owner: document; anti-patterns: a panel with its own vertical scroll, a tab row that
  scrolls sideways or hides a tab, panels that stay hidden when scripts do not run.
- Layout: firewall panel - packet inputs and the policy table must be read together -> narrow
  controls column beside the evaluation result and wide policy table from 1440px (result sits
  above the table so controls and live verdict remain above the fold); from 768px the samples
  and the packet form share a row above the result and the table; one column below
  (https://github.com/changeroa/StyleGallery/blob/main/patterns/split-sidebar/sidebar.md);
  scroll owner: document; anti-patterns: a table that scrolls sideways on a phone, a result
  placed below the fold of its own controls on desktop.
- Layout: detection and header panels - controls first, then the output they change -> stack
  (https://github.com/changeroa/StyleGallery/blob/main/patterns/stacking/stack.md); scroll
  owner: document; anti-patterns: controls split above and below the output, a timeline wider
  than the viewport.

## 5. Components

### Primitives

#### Surface card

- **Structure**: any static content block (`about-content`, `expertise-block`,
  `profile-card`, `operated-card`, `project-item`, `achievements-list`, `cover-letter-card`,
  `timeline-card`, `hiring-review-packet`, `project-evidence-matrix`).
- **Recipe**: `--bg-card` (or `--glass-bg` where content sits over the atmosphere), 1px
  `--border-subtle` edge, `--radius-lg`, `--shadow-card` (top highlight + small drop).
- **States**: static. Non-interactive cards never move or recolor on hover.

#### Interactive surface

- **Structure**: link or button cards (`hero-public-proof a`, `hero-review-path a`,
  `role-chip`, `project-review-rail__link`, `project-evidence-card`, case-study
  `project-card`, `skill-domain-card`, `contact-item`).
- **Recipe**: surface card at `--radius-md`. Hover (pointer devices) and focus:
  `--state-hover-bg` fill and `--state-hover-border` edge. Pressed: `--state-pressed-bg`
  without transition. Selected: `--accent-wash-3` fill plus a glyph (check on role chips,
  rotated chevron on skill cards).
- **Motion**: color only; no lift. Keyboard focus adds the 2px accent ring.

#### Button (`.link-subtle`)

- **Variants**: ghost (`--surface-ghost`, `--border-control` edge) and primary
  (`.link-subtle--primary`, `--color-accent` fill under the `--sheen-accent` top light
  with a `--highlight-accent` inner edge, `--text-inverse` text).
- **Spacing**: 44px minimum height, `--space-2` × `--space-4` padding, `--radius-full`.
- **Type**: `--font-label`, `--text-sm`, `--font-medium`.
- **States**: hover on pointer devices (ghost: `--state-hover-fill` layered over its surface,
  `--state-hover-border` edge and accent text; primary: `--color-accent-light` fill); pressed
  without transition (ghost: `--state-pressed-fill`; primary: flat `--color-accent` without
  sheen or highlight) plus a `--motion-press` nudge that reduced motion drops; focus-visible
  ring; disabled at `--state-disabled-opacity`, still legible.

#### Badge and tag

- **Structure**: `phase-badge`, `project-meta-badge`, `tech-tag`, `tag`, `expertise-tag`,
  `cert-status`, `status-badge--active`.
- **Recipe**: `--font-label` (tech tags and badges with Latin values use `--font-mono`),
  `--text-xs`, `--radius-sm` (pills use `--radius-full`), tinted text with a matching
  `--accent-wash-*` or status wash; edges at most `--accent-line-soft`.
- **Accessibility**: badges are plain text and never carry `aria-label`. The timeline phase
  badge adds a visually hidden prefix (`.sr-only`, e.g. 단계:), and the active status badge
  gives assistive tech its longer wording the same way while the short label stays visible.

#### Section heading

- **Structure**: `.section-title` (`h2`) inside each `main > section`.
- **Signature**: a mono two-digit index from a CSS counter is drawn before the title
  (`content: counter(...) / ''`, hidden from assistive technology).

### Section order

Every locale renders the same order: hero → resume (experience) → projects → lab (demos) → skills →
about → certifications → cover letter → operated → contact. Experience and projects come
first because they carry the hiring evidence; section ids never change because anchors and
tests depend on them.

### Site header

- **Structure**: `.site-header > nav.minimal-nav` with logo, phone language list, toggle,
  links and desktop language list. The language switcher renders twice
  (`lang-switcher--phone` before the toggle, `lang-switcher--desktop` after the links), each
  `display: none` outside its breakpoint (768px), so exactly one is exposed and DOM order
  equals visual order at every width without positive `tabindex`.
- **Links**: localized labels in section order (KO 경력/프로젝트/데모/기술/소개/연락처, EN
  Experience/Projects/Demos/Skills/About/Contact, JA
  経歴/プロジェクト/デモ/スキル/概要/連絡先); never English abbreviations on a KO or JA page.
- **Fit**: from 769px the six links, the logo and the language switcher share one row in every
  locale without overlap or page overflow; links keep 44px targets and `--space-2` between
  neighbours.
- **Surface**: full-bleed band of `--surface-header` with `--glass-blur` and a 1px bottom
  divider; inner content aligns to the page container.
- **Accessibility**: 44px targets at least `--space-2` apart, localized toggle names, current
  language marked with `aria-current` and the `--border-control` edge.
- **Without JavaScript**: the phone toggle is hidden and the links show as a wrapping row.

### Hero

- **Structure**: `.hero-content > .hero-layout` holds `.hero-identity` (name `h1`, role line,
  one value sentence, `ul.hero-proof-list`, `.hero-cta`, `ul.hero-trust`) and `.hero-aside`
  (the profile photo card `.hero-portrait` plus one `.hero-availability` status).
- **Hierarchy**: the name uses `--text-7xl` (`--leading-none`, `--tracking-display`); the
  value sentence uses `--text-2xl` in `--text-primary`; proof bullets stay `--text-base`.
- The interview and PDF links share the first row on phones. The featured career link
  spans a second row. All three actions fit a 375 × 667 viewport in every language.
- **Trust chips**: built from data — up to four active certifications, verbatim
  official names, outlined pills under a hairline (awards stay in the About profile bento).
- **Layout**: two columns from 1024px (identity, then the aside aligned to the top of
  the identity column); below that the aside becomes a row above the name. The shell keeps the masked operations grid; no glow layer.
- **Copy**: the value sentence states what the owner does, never what the page contains. One
  availability status only. The hero carries no recruiter summary, public-project cards,
  review-path cards or role filters.

### Hero proof list

- **Structure**: `ul.hero-proof-list > li`, at most two items.
- **Layout**: one readable column (max 46rem) at every width; `--space-3` gap.
- **Markers**: a 6px accent dot with a soft ring. Static, no motion.

### Role chips

- Matching projects determine the count. Selected topics also show localized
  `.role-evidence` links to the matching career entries and cases available in that locale.
- **Placement**: `section.role-quick-paths` sits at the top of the projects section, above
  `#project-list`, and filters that list.
- **Structure**: `button.role-chip > label + separator + proof` plus a count slot the server
  reserves and the client fills, so filling it never reflows; the separator is
  hidden visually. The label and count share the first line; when both do not fit, the count
  wraps under the label so the label never breaks mid-word.
- **Variants**: four columns from 1024px, two below.
- **States**: disabled until the script binds the filter (SSR, `cursor: wait`), hover (pointer
  devices) and focus, pressed (`aria-pressed="true"`: `--accent-wash-3` fill and a check glyph
  before the label). Without JavaScript the filter is not offered.
- **Filtering**: selecting a chip moves the matching projects to the top of the list, each
  group in its original order. The `topic` query parameter restores that selection when
  sharing, refreshing, or moving through browser history. A match that sits behind the more button appears without
  expanding the list. Matches keep a neutral `--border-control` edge, take an `--accent-wash-2`
  wash and show a `.project-role-badge` (check glyph plus a localized label: KO 역할 일치, EN Role
  match, JA ロール一致) above the title. Roles match whole-token keywords, and the reorder animates
  card positions (FLIP; instant under reduced motion). Every other project
  is desaturated (`--filter-dimmed`) on the darker `--bg-primary` surface with a plain border;
  its text keeps its colour and full opacity, so contrast stays at WCAG AA, and hover or focus
  restores the normal card. Pressing the selected chip again restores the original order,
  clears the status text and removes both treatments; on phones the carousel returns to its
  first card.

### About

- The first two career highlights stay visible when two or more remain. The rest
  expand in place and stay available in print and without JavaScript.
- **Structure**: `.about-grid` holds the narrative (`.about-content`) and the expertise
  card (`.expertise-block`, top-aligned so it never stretches into an empty card). The
  profile bento follows full width below 1024px; from 1024px the section is one grid where
  the narrative spans the left column and the expertise tags and the profile bento stack on
  the right. The former achievements list and the core-competency bullets are gone because
  they repeated the experience and project sections.
- **Narrative**: `.about-list` with short accent dashes; no side border.
- **Expertise**: tags in `--font-label` only.
- **Measure**: `.about-content` keeps a 70ch cap when standalone; inside the grid it fills
  its column.

### Profile bento

- **Structure**: `.profile-bento > .profile-card`. The photo card moved to the hero
  (`.hero-portrait`, still a `.profile-card--photo`).
- **Layout**: from 1024px the cards flow in two CSS columns inside the right column of the
  about grid (narrative and right column split 2:3), so a tall card never leaves a gap beside a
  short one; two grid columns from 641px, one below.
- **Order**: education, awards, languages, open source, military. Awards sit beside
  education because both come from the same school, and this order balances the two
  desktop columns.
- **Award names**: a leading year is joined to the next word with a no-break space, so a
  narrow column never leaves the year alone on its line, and Japanese names get `<wbr>` where
  kanji meet katakana so they wrap between words instead of inside one; the visible text stays
  verbatim. When an award references a public project, its link opens and focuses that card.
- **Type**: labels in `--font-label`; values in `--font-sans`.
- **Languages**: names and proficiency levels are translated at render time on KO and JA
  pages; the EN page shows the source values. Each language sits on its own line, and a
  trailing parenthetical note (ASCII or full-width) never wraps inside itself.
- **Education status**: the status and its parentheses sit in `.profile-card__status` and
  never wrap, whatever the card width.

### Cover letter

- **Structure**: `article.cover-letter-card` with chrome strip, headline, numbered
  paragraph rail and closing line.
- **Rules**: the paragraph rail is a continuous spine with mono indices; the closing
  prompt is mono while the closing sentence is sans. The decorative quote glyph sits in the
  headline's top padding, clear of the headline text at every width. The chrome path truncates
  with an ellipsis when the strip is too narrow.
- **Fold**: the server renders every paragraph and `.cover-letter__toggle`; all but the first
  fold only under `html.js` (set by an early inline script with a bounded fail-safe), so the
  letter stays readable without JavaScript. The toggle's label names how many paragraphs it
  reveals (an unlabeled fold once read as missing text). Print shows every paragraph. From 1024px the
  card is a grid: the headline sits in a left column beside the paragraphs and the toggle.
  There the English headline steps down to `--text-2xl`; its longer words otherwise take four
  lines.

### Career timeline

- **Structure**: `ul.incident-timeline > li.timeline-node > marker + content(header + card)`.
  The settled timeline is server-rendered from the page data; the client binds to it and
  never replaces it, so a slow or failed script leaves every role in place. Roles are not tab
  stops: each opens through a native `button.timeline-expand-btn` (`aria-expanded`,
  `aria-controls`).
- **Layout**: a single left rail at every width. The rail sits in a fixed marker column
  (`--timeline-rail-x`), the dot is centered on it, and the card fills the remaining width.
- **Card**: company, role and team on the left; up to three achievements visible as
  `ul.timeline-highlights` on the right (desktop) or below (mobile). A role without
  achievements shows its full description as `.timeline-summary` — never a truncated line.
- **States**: active role dot carries a static success ring (no pulse); the expand button
  exists only when there is more (remaining achievements or the role description), and
  cards expand via `.timeline-node.is-expanded .timeline-details`.
- **Current engagement**: when the current record identifies a contract type and client,
  the career card shows the contract type beside the role and labels the client below it.
- **Earlier roles**: the four most recent roles stay visible; older ones carry
  `.timeline-node--older` and appear when `.timeline-more-btn`, labelled with their count,
  is pressed; they collapse only under `html.js`. Print shows every role. The resume actions row (PDF, contact) is centered under
  that button. On the Korean page this row also offers the five-page career history,
  while the hero identifies its résumé as the two-page summary.

### Certifications

- **Structure**: `ul.cert-list > li.cert-item` (status, name, issuer, date).
- **Parentheticals**: a short trailing parenthetical (an abbreviation or an English name)
  stays whole (`.cert-paren`); a longer one on the issuer is a translated institution name and
  moves to a full-width row of its own (`.cert-issuer-alt`, `lang="en"` when Latin), so it
  never wraps beside the date.
- **Layout**: two columns from 769px and three from 1200px, rows separated by hairlines.

### Project list item

- **Structure**: `li.project-item` with header, case notes (`dl.project-case-notes`), an
  optional diagram, optional description remainder, tech line, one status badge and links.
- **Case notes**: up to three rows — 문제 / 한 일 / 결과 (EN Problem / What I did / Result,
  JA 背景 / 担当 / 結果), one per description sentence. A row whose sentence is missing is left
  out rather than filled with the tagline or the tech list, and the `dl` carries no ARIA role or
  label so its `dt`/`dd` pairs keep description-list semantics.
- **Badges and links**: one status badge (LIVE when a demo or dashboard exists, otherwise the
  activity badge), localized: KO 공개 중 / 운영 중, JA 公開中 / 運用中, EN LIVE / ACTIVE. No
  language or REPO badge. A demo URL equal to the repository URL (ignoring one trailing
  slash) is ignored, so a repository-only project keeps its activity badge and shows no Demo
  link. Links are labelled pills with a `↗` glyph (`project-links.css`: `--font-label`,
  `--border-control` edge, the shared state recipe),
  never bracketed text, and only links that belong to the project. Pill text follows the
  locale where a word is translated (demo link: KO 데모, EN Demo, JA デモ; GitHub and dashboard
  names stay as written), and every link's accessible name contains its visible text.
- **Featured**: the first three projects (by `displayOrder`) render as
  `.project-card--featured` with a diagram; the rest collapse behind the more button. From
  1024px every featured card uses the same diagram column (`--featured-diagram-width`, the
  widest narrow diagram plus its panel), so case notes and diagram panels line up from card
  to card.
- At 640px and below, the horizontal carousel fits the height of the current card.
  Expanding the list focuses the first newly revealed title, skipping visible topic
  matches. Tablet cards give technology names and action links separate rows.
  Cards in the phone carousel take 90% of
  the width so the next one peeks in as a card edge, not as cut text, and the scroll
  container fades out at its right edge (`--mask-carousel-edge`) until the list is scrolled
  to its end. The role filter scrolls the carousel to its first match.
- **Disclosure controls**: the project, earlier-role and cover-letter buttons share one pill
  (`project-more.css`), are server-rendered, and always state what they reveal; the content
  behind them collapses only under `html.js`, so nothing is hidden without JavaScript.
- **Measure**: descriptions and case-note sentences cap at `--measure-prose`, so wide
  non-featured cards keep a readable line length.

### Architecture diagram

- **Structure**: `figure.project-diagram` with two build-time SVGs (`--wide` left-to-right,
  `--narrow` top-to-bottom), each `role="img"` with its own `<title>`/`<desc>`.
- **Data**: a `diagram` spec on the project in the SSoT; nodes name only components that the
  project's own text mentions. Edge labels are localized; tech names stay identical. Labels
  sit inside a `--bg-primary` backdrop pill (`edge__label-bg`) painted above all paths so lines
  never cut through text.
- **Layout**: SVGs render at intrinsic size (`max-width: 100%`) so text keeps one scale.
  Featured cards place the narrow variant in a right column from 1024px; tablets show the
  wide variant below the notes; phones show the narrow variant. The wide variant spaces its
  columns by content (the widest node plus a 56px gap, or the widest edge label leaving the
  column), so tablets show it close to intrinsic size.
- **Phone layer list**: a diagram whose narrow SVG is wider than 200px (it would shrink in a
  320-390px phone column) also renders `ol.project-diagram__layers` and the figure gets
  `.project-diagram--layered`. At 640px and below that figure hides the narrow SVG and shows
  the list instead: one row of wrapping node chips per layer, a decorative down arrow between
  rows, and the labels of the edges entering a row above it. Chips reuse the node-kind washes
  and edges; Latin labels use the mono face, Korean or Japanese labels the sans face. SVG
  node and edge labels that contain Korean or Japanese carry a `--cjk` class for the same
  switch.

### Case-study grid and deep dive

- **Structure**: server-rendered `#case-studies` contains eight native `details.case-study`
  rows in KO, EN and JA. Each summary names its case and period; the readable body remains
  available without JavaScript. A `button.case-study__open` enhances it with the existing
  `.deep-dive-overlay`. Canonical localized facts supply descriptions and outcomes; private
  content-pack metadata owns case identity, source mapping and architecture.
- **Financial data case**: its timeline link targets the example inside the native disclosure.
  Radio buttons switch between a valid synthetic response and a renamed field. Both the
  contract check and the valuation result remain accessible with JavaScript disabled.
- **Disclosure**: the case list is independent of the project list's more button. Career
  summary links open the matching case directly, including distinct build and operations
  cases. Either launcher records the same `#case-*` address. Back returns the reader
  to the launcher and its scroll position, and Forward reopens the dialog. Opening a shared
  address in a new tab expands the case inline.
- The security operations and financial contract details link to standalone sharing pages at
  `/cases/security-operations/` and `/cases/finance-contract/`. The same paths under
  `/en/` and `/ja/` preserve the case across language changes. Each page serves its case
  body, social metadata and preview image to readers and link crawlers. The portfolio
  link returns to the case's original fragment.
- **Overlay body**: overview, available outcomes, architecture and tools use localized
  headings. Empty outcomes and component sections are omitted.
- **Architecture**: case-study diagrams render server-side and in dialogs as an ordered step
  list (`ol.architecture-steps > li.architecture-step`) at every width, with a down-arrow
  connector between steps and any text written between two boxes shown as that connector's
  caption. Captions sit on their own row above the step and wrap rather than being cut off.
  Terminal and continuing forks group sibling outputs in inset branch cards under their source
  in both views (`ul.architecture-outputs`, with vertical `ol.architecture-branch-steps` chains
  for continuing branches). Unstructured or single-box diagrams fall back to the monospace box.
- **Motion**: native case rows render immediately without entrance animation.
- **Dialog**: the overlay is the single scroll owner and the panel clips. The close control is
  a sticky in-flow 44px button (safe-area aware), visible at every scroll position. Opening
  moves focus to it exactly once; an open-instance token cancels pending entry work on close,
  the closed dialog is `inert`, and focus returns to the launcher once. In the period,
  numerals and separators stay mono and a localized word (현재, 現在) is its own span in
  `--font-label`.

### Lab demos

- **Placement**: `section#lab.section-lab` follows the projects section. Section title KO 데모,
  EN Demos, JA デモ; the header links to it.
- **Brief**: a reviewer explores security controls and an incident investigation.
  Primary action: none of its own. The page keeps one prominent action (the hero contact link);
  every lab control uses the ghost button, option or field recipe. Priorities in reading order:
  what can be tried (tabs and panel title), the controls, the result with its reason.
- **Left out on purpose**: score gauges and stat tiles, percentages and ratios, packet or
  particle animation, a terminal skin or typing effect, hype badges, auto-running or
  auto-cycling demos, any request without a press, success animation, tooltips that hold
  required information.
- **Required content**: the intro sentence that says which demos use synthetic data and which
  one sends real requests; five tabs; per panel a title, one sentence saying what to try,
  labelled controls and a result that states its reason; the per-demo items below.
- **Data**: the simulated records use synthetic examples. The VPN conclusion comes from the documented career entry. Public addresses come from the documentation ranges (192.0.2.0/24,
  198.51.100.0/24, 203.0.113.0/24), private ones from 10.0.0.0/8, host names from `example.com`.
  No employer, client, person or real system appears in a demo.
- **Structure**: `p.lab-intro`, then `div.lab` holding `div.lab-tabs` (five `button.lab-tab`)
  and five `div.lab-panel` (ids `lab-firewall`, `lab-detection`, `lab-headers`, `lab-vpn`, `lab-audit`), each with
  `h3.lab-panel__title`, `p.lab-panel__desc` and `div.lab-panel__body`. Panels are `div`s, so the
  page keeps one `section` per page region.
- **Tabs**: WAI-ARIA tabs with automatic activation. Left/Right, Home and End move focus and
  selection, only the selected tab is in the tab order, and the selected tab takes
  `--accent-wash-3` and a check glyph. Labels are one noun (KO 방화벽 정책/탐지 룰/응답 헤더/VPN 진단/감사 증빙, EN
  Firewall/Detection/Headers/VPN/Audit evidence, JA ファイアウォール/検知ルール/ヘッダー/VPN診断/監査証跡). Tabs wrap
  without sideways scrolling at 320px, and no label breaks inside a word. A panel id in the URL
  hash selects that tab on load and on `hashchange`.
- **Without JavaScript**: the tab row is hidden, all panels show in order. VPN and audit evidence disclosures support native
  keyboard and touch input. The other panels show their explanatory note and disabled controls. Panels
  collapse to the selected one only under `html.js`.
- The URL fragment records the selected demo for sharing, reload and language changes.
  Tab exploration reuses one history entry and preserves an explicit lab landing point
  for Back. Reloading resets demo inputs and returns the header check to idle.
- **Shared primitives** (`lab.css`, `lab-controls.css`, `lab-output.css`): `.lab-panel` (surface
  card), `.lab-option` (selectable option button: interactive-surface recipe, `aria-pressed`,
  check glyph when selected), `.lab-field` (visible label above an input, select or range;
  `--surface-inset` fill, `--border-control` edge, 44px height, the default value repeated as
  placeholder), ghost `.link-subtle` buttons for actions, `.lab-result` (`role="status"`, verdict
  line plus reason), `.lab-verdict` (glyph plus label for allow, deny, warn and neutral; colour
  never carries the verdict alone), `.lab-table` (label-face headers, mono for Latin tokens, rows
  that stack when the panel body is narrower than 720px so a table never outgrows its card),
  `.lab-group` (fieldset and legend over an option row), `.lab-switch` (on/off switch with a
  check glyph), `.lab-earlier` (label on a result kept from an earlier run), `.lab-code` (mono
  block that wraps and can be selected), `.lab-note` (muted small print). Row and option state
  uses the wash ramp and a glyph: no coloured side bar, no accent outline. A selected tab or
  option trades side padding for its glyph, so a selection never moves or resizes a control.
  Output wells (`.lab-result`, `.lab-code`, the firewall findings) sit on `--surface-inset`
  without a frame of their own, so the panel stays the one card. Control labels, verdict chips,
  table headers and Latin tokens (CIDR ranges, service tokens) are fixed copy and stay on one
  line; the sample packet options and the two detection switches take two lines by design: a
  sample names its source and then its destination after an arrow, a switch names its effect and
  then, in parentheses, what it applies to; each line stays whole, so they keep one height. A
  header name breaks at its spaces; a word of it stays whole in the table and wraps
  inside only in a stacked row narrower than the word. Free-form values (observed header values,
  raw headers) wrap anywhere.
- **Line breaks**: sentences (intro, titles, descriptions, notes, result reasons, findings,
  summaries, messages, the row sentences of both demos) break only between phrases. The copy
  joins the words of a phrase with U+00A0: a noun with its modifiers, a verb with its auxiliary,
  a short clause that fits a phone line, a quoted rule name. A Japanese sentence ends a phrase at
  、 and 。 and at U+200B, and U+2028 starts a new line. A phrase is an inline block
  (`.lab-phrase`), so it moves to the next line whole and wraps inside only where its column is
  narrower than the phrase. Japanese labels break only at a space or at punctuation. In the
  firewall table a phrase of a rule name stays on one line; in a stacked table a cell that holds
  a sentence puts its label above it, and in the header table that cell keeps about a third of
  the width. English prose keeps a reading measure of about 70 characters a line
  (`--measure-lab-en`); Korean and Japanese keep the panel measure.
- **Phone type**: at 640px and below, sentences inside the demos use `--text-base`; labels, chips
  and mono tokens keep the label size.
- **VPN diagnosis** (`#lab-vpn`) presents fictional device, session and change records as native
  disclosures. The last disclosure gives the documented incident finding and links to the role.
- **Audit evidence review** (`#lab-audit`): primary action is to choose which evidence needs
  follow-up. Reading priorities are the synthetic-example notice, approval/configuration/verification
  comparison, then the selected explanation. A description list presents the change record;
  three native `details` choices explain why an approval or configured value cannot replace
  execution evidence. The missing verification record names the evidence needed without claiming
  a successful test or audit result. `AUDIT_CASE.careerId` connects the demo and its actual role.
  No private configuration, score, or invented employer outcome appears in the example.
  Layout: existing lab panel and native disclosure recipe; label/value rows stack below a
  32rem panel width, followed by full-width choices with `--control-min` targets and focus rings.
- **Firewall policy simulator** (`#lab-firewall`): a packet (sample options, or source,
  destination, protocol and port fields) is evaluated top-down against an editable policy. The
  first enabled rule that matches decides, and an implicit deny closes the list. The table marks
  each rule as not matched (with the field that failed), matched, or not evaluated; the result
  names the deciding rule. Each rule moves up or down with buttons and switches on or off, and a
  reset restores the default. A policy check lists rules that an earlier rule fully covers and
  any enabled allow rule that covers every source, destination and service. Each finding is two
  sentences, what is wrong and which rule causes it; the second starts on a new line at the same
  edge as the first, with the warning glyph hanging in the left padding.
  Invalid input shows its cause beside the field and leaves the last result in place, marked as
  earlier until a valid packet is evaluated, also when a rule change re-evaluates it. The trace
  column keeps the width of its longest label (each trace cell holds every label, hidden, under
  the one it shows), and on a narrow panel the result keeps room for its longest reason, so
  pressing a switch or a sample never moves the table under the pointer.
- **Detection rule tuning** (`#lab-detection`): one hour of synthetic authentication events from
  six sources with a stated ground truth (three attacks, three benign). Controls: failure
  threshold, time window, count mode (failures or distinct accounts), service-account exception
  and repeat-alert suppression, plus presets. From 768px the preset group spans the row and
  the time window and count mode sit side by side under it; from 1024px the three groups share
  the top row with balanced spacing, and the threshold slider shares the second row with the two
  switches aligned to the same `--control-min` baseline. The time-window label carries the unit
  (KO 시간 창 (분)) and its five bare-number options keep equal tabular widths (fitting one row
  down to 320px). Each source row puts its timeline beside the row text from 1024px and under it
  below that; from 768px the fixed-width address (`--lab-det-addr-width`), ground truth and
  verdict align on the first line while the activity description spans the full info width
  beneath them so verdict changes never reflow prose; on a phone the address and the verdict
  share the first line of a row and the description and ground truth run under them at full
  width. Output, in this order: the summary (attacks detected and missed, false alerts, alerts
  sent) right under the controls, so a change shows where it was made; a timeline with an axis
  header (`0m`–`60m` aligned to the padded track coordinates so boundary marks at `0m` and `60m`
  never clip), one row per source and its verdict (detected, missed, false alert, quiet), and
  aspect-preserving non-scaling-stroke marks; a visual swatch legend aligned to the track
  symbols (with a screen-reader sentence equivalent); and the equivalent SPL with its throttle
  settings. The simulation uses the same fixed buckets
  the SPL shows. A published rule source, when supplied by the matching public project,
  opens from below the result in a new tab.
- **Response header check** (`#lab-headers`): a button sends two `HEAD` requests for the current
  page and reports what this browser received: CSP default, per-response nonce (the two nonces
  differ), `strict-dynamic`, frame blocking, HSTS, MIME sniffing, referrer, cross-origin and
  permissions policies, and the rate-limit counters. Referrer-Policy is met when the policy the
  browser applies keeps the path and query from other origins (no-referrer, same-origin,
  strict-origin, strict-origin-when-cross-origin); Permissions-Policy is met when camera and
  geolocation are off. Each row gives the header, the observed
  value, a verdict and one sentence on what it prevents; the raw headers sit behind a
  disclosure. Nothing is shown as observed before a check has run. On a phone the status
  message takes its own line under the button.

| State, and what decides it                        | The user sees                                                                                                       | Next action offered | Requests that run                        | Must not show or run                           | Leaves by                        |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------- | ---------------------------------------- | ---------------------------------------------- | -------------------------------- |
| Idle: no check has run                            | what the check does and the control list without values                                                             | Run check           | none                                     | observed values, a verdict, a time             | pressing the button              |
| Checking: requests pending                        | the button in its busy state at the same size; an earlier result stays                                              | none                | two `HEAD` requests, one after the other | a second run, a cleared result, an empty table | both settle, or the 8 s deadline |
| Checked: both responses arrived                   | one row per control with observed value and verdict, and the time of the check                                      | Run again           | none                                     | the previous error, a busy state               | pressing the button              |
| Limited: a response is 429                        | the limit message with the wait from `Retry-After`; an earlier result stays, marked as earlier                      | Run again           | none until pressed                       | a verdict built from the 429 response          | pressing the button              |
| Failed: network error, deadline or another status | the cause and what to do next, next to the button (under it on a phone); an earlier result stays, marked as earlier | Run again           | none until pressed                       | "no header" verdicts, an empty success         | pressing the button              |

- **States**: every control ships hover (pointer devices), pressed, focus-visible and disabled.
  Controls are server-rendered disabled and enabled when their module binds. Results announce
  through `role="status"`; a changed verdict never moves focus.
- **Motion**: colour transitions, and the switch thumb slides to its side; under reduced motion
  the thumb moves without sliding. Panels switch without animation.
- **Print**: the section is not printed.

### Skill domain cards

- **Structure**: static `article.skill-domain-card` (icon, `h3`, count) with every skill as a
  visible `li.skill-item` pill in a `ul.skill-list` labelled by the heading. The cards are
  server-rendered per locale. At phone widths a labeled native select above the carousel
  lists the same headings, in reading order. Choosing a category brings its card into view.
  Swiping updates the select to a heading in the visible column. Without JavaScript the
  phone layout stacks the cards vertically.
- **Rules**: no accordion, no search box, no tier label; cards are static surfaces. Cards
  flow in CSS columns (up to three, each at least 16rem) so short cards fill the gaps a row
  grid leaves; reading order runs down each column. On phones the cards form a two-row
  horizontal snap carousel of 88%-wide columns with the same right-edge fade as the project
  carousel, so the next column peeks in as a card edge; a domain with
  more than ten skills (`.skill-domain-card--tall`) spans both rows, so a short card never
  leaves an empty band under the carousel.
- **Carousel access**: the skills grid is a named group (KO 기술 스택, EN Skills, JA スキル).
  It takes `tabindex="0"` and the 2px accent focus ring only while it overflows sideways (the
  phone carousel), so keyboard users can scroll it there and desktop has no extra tab stop.
- **Pills**: skills with Korean or Japanese text use `--font-sans` with no tracking, never
  the mono face.

### Operated, contact and footer

- `.operated-grid`: three columns from 769px of surface cards.
- `.contact-grid`: one column on phones, two from 768px and, from 1024px, one equal column
  per item (`auto-fit` collapses empty tracks) of interactive surfaces with a `>` prompt, so
  the row never ends in an empty cell. Items are GitHub, LinkedIn, Blog (optional, when
  `contact.blog` is an `http(s)` URL) and Email (an optional GitHub Bot link adds one cell);
  none points back to the portfolio itself. Every item stacks its label over a muted, selectable
  value: the profile handle (the URL's last path segment, falling back to the URL hostname for
  root blog links) for links, whose accessible name includes it, and the address for Email.
- `.site-footer`: muted build line; links underlined and at least 44×44px. At 480px and below
  the build line drops its middle-dot separators and spaces its items, so a wrapped line never
  ends in a dot.

### Mobile action bar and back-to-top

- `.recruiter-action-bar`: fixed glass bar above the safe area on ≤768px, labels in
  `--font-label`. It stays hidden while the hero actions or the cover letter are in view
  and sets `body.has-action-bar` while visible. Its three links size to their labels (at
  least 44px wide) and never wrap, so localized labels such as 職務経歴書PDF stay on one
  line at 320px; the dismiss button stays a 44px square. Neighbouring controls keep
  `--space-2` between them; at 360px and below the bar reflows (the primary link on the first
  row, the other links and the dismiss button on the second) instead of shrinking targets.
- `.back-to-top`: 44px glass square, shown after 400px of scroll; on ≤768px it hides while
  the action bar is visible so two floating controls never cover the text. It also hides while
  its box would overlap cover-letter text (measured from the real boxes with 8px clearance),
  and stays visible where it sits in the gutter on wide viewports.

### Icon-only control tooltips

- The nav toggle, dialog close, action-bar dismiss and back-to-top opt in with `data-tooltip`
  (opens below) or `data-tooltip="above"`. `tooltip.css` renders the control's `aria-label`
  through `::after`, so the tooltip is localized, follows state changes such as the toggle's
  open/close label, and never changes the accessible name.
- It shows on pointer hover (hover-capable devices only) and on `:focus-visible`, aligns to the
  control's right edge so it opens leftward and stays inside the viewport from 320 to 1920px
  (`--tooltip-max-width`), and uses system colours in forced-colors mode.
- A control whose accessible name carries more context than a hint needs adds
  `data-tooltip-label`, and the tooltip shows that label instead. The firewall table's move and
  on/off controls show the action alone (KO 위로 이동) while the name also says which rule; the
  label is always the start of the name. Their hints open right under the control, the move
  hints towards the switch, so a hint never covers the trace text of the next row. A move
  control that cannot be used shows no hint.
- A hint can cover part of a neighbouring control, so Escape puts the hint of the focused or
  hovered control away without moving focus or the pointer (`ui.js` sets
  `data-tooltip-dismissed`); it shows again once focus or the pointer has left and come back.

## 6. Motion & Interaction

### Timing

| Type     | Duration            | Easing       | Usage                        |
| -------- | ------------------- | ------------ | ---------------------------- |
| Micro    | `--transition-fast` | `--ease-out` | Button press and icon shifts |
| Standard | `--transition-base` | `--ease-out` | Hover and color transitions  |
| Emphasis | `--transition-slow` | `--ease-out` | Card and overlay entrance    |

### Rules

- Animate `transform`, `opacity`, and color; disclosures and role reordering also animate
  their real geometry with the Web Animations API (`--duration-base`, `--ease-out`, the same
  timing in and out). An interrupted animation continues from the current height, and under
  `prefers-reduced-motion: reduce` the layout changes instantly.
- Only interactive elements react to hover; there is no global link or button lift.
- Sections render in place at first paint; there is no scroll-reveal fade.
- In-page anchors share one delegated handler: it scrolls with the header offset, uses
  `behavior: auto` under `prefers-reduced-motion: reduce` (evaluated at call time), updates the
  hash and moves focus to the destination (`tabindex="-1"` and `data-anchor-target` on
  non-interactive targets, whose focus outline is suppressed), so the skip link and menu links
  land focus where they point.
- No permanent loops: status dots and level indicators are static.
- `prefers-reduced-motion: reduce` stops animations and keeps only opacity and color
  transitions, so nothing moves or resizes, and never leaves content in a hidden entrance state.
- Every interactive element shows hover (pointer devices), pressed, focus-visible and, where
  it can be disabled, disabled states (section 2, state recipe).

## 7. Depth & Surface

| Level     | Token                                          | Usage                                       |
| --------- | ---------------------------------------------- | ------------------------------------------- |
| Card      | `--shadow-card`                                | Resting cards (top highlight + small drop)  |
| Hover     | `--shadow-card-hover`                          | Hovered interactive cards                   |
| Prominent | `--shadow-lg`                                  | Hero shell, fixed bars, overlays            |
| Glass     | `--glass-bg`, `--glass-border`, `--glass-blur` | Evidence blocks and floating mobile actions |
| Accent    | `--sheen-accent`, `--highlight-accent`         | Primary action fill: top light, inner edge  |

Shadows are tinted to the page hue (`rgb(4 6 10 / …)`), never neutral black. Surfaces feel
layered through tonal shifts first, then low-opacity borders, then shadows only where
elevation communicates interaction or focus.

The page atmosphere (`--gradient-page-atmosphere`) is fixed to the viewport. Its middle band
is `--bg-secondary` at 35% over `--bg-primary`, never the full `--bg-secondary`: cards over a
full `--bg-secondary` band lose their tonal step exactly where the reader is looking.

## 8. Accessibility Constraints

- Text contrast meets WCAG AA on every surface; `--text-muted` is the floor for text.
- `prefers-contrast: more` strengthens the dark theme (brighter secondary/muted text,
  stronger borders, solid surfaces); it never swaps individual tokens to a light theme.
- `forced-colors: active` hands surfaces and focus to system colors.
- Touch targets are at least 44×44px (`--control-min`) with at least 8px between
  neighbours; focus-visible rings are 2px accent with offset (`--focus-ring-*`).
- Control edges keep 3:1 against their surface (`--border-control`).
- Print renders black on white. The first page includes the full URL of the résumé PDF in
  the reader's language. Project and career lists flow down the page, and web controls
  such as copy buttons and lab tabs are hidden.

## 9. CSS Architecture

`src/styles/main.css` is the ordered import graph; cascade order is part of behavior:

1. Tokens: `variables.css` (foundations: palette, washes, states, type, spacing, motion)
   and `variables-components.css` (technology tag colors and component recipes: surfaces,
   rings, markers, icons, measures, diagram type, focus, print). No other file defines tokens.
2. Base: `base.css`, `accessibility.css`.
3. Layout: `layout.css`, `site-header.css`.
4. Primitives: `surfaces.css`, `buttons.css`.
5. Sections: hero, recruiter, about, cover letter, timeline, credentials, projects,
   deep dive, lab, skills, operated, contact, action bar files in page order.
6. Cross-cutting: `animations.css`, `cjk-typography.css`, `contrast-modes.css`,
   `print.css` (last).

Rules: one component per file, no late "stabilization" override layers; a fix
lands in the file that owns the component.

## 10. Accepted Debt

- The JA page is produced from the KO shell by string transforms
  (`lib/japanese-template/`), so JA-only layout needs land as CSS `:lang(ja)` rules.
- Inline `<style>` blocks in the content-pack HTML shells (font faces, theme transitions)
  stay outside this stylesheet because their CSP hashes are computed at build time.
- `@page` cannot read `:root` custom properties, so the print page margin stays a literal in
  `print.css`.

## 11. Template Size Exception

`apps/portfolio/index.html` and `apps/portfolio/index-en.html` remain oversized legacy
HTML shells because they carry document metadata, structural landmarks, and build
placeholders for the generated Cloudflare Worker. New repeatable or frequently edited
content must be split out of these files.

Current split points:

- Hero content is generated by `apps/portfolio/lib/hero-content.js`.
- Locale page assembly is handled by `apps/portfolio/lib/localized-page-builder.js`.
- Resume, project, skill, contact, and cover-letter content continues to flow through
  existing placeholder generators.

Allowed edits inside the oversized HTML shells are limited to stable document structure,
SEO metadata, section order, and placeholder placement. Copy, cards, or interactive UI logic
should live in generator modules or CSS modules instead.
