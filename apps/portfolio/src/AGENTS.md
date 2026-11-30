# PORTFOLIO SOURCE KNOWLEDGE BASE

**Generated:** 2026-11-02
**Commit:** `f2142ccf`
**Branch:** `master`

## OVERVIEW

Browser CSS and feature modules composed into the generated portfolio Worker.

Scope reason: score 5; retained browser-source domain.

## WHERE TO LOOK

| Task                  | Location                                                  | Notes                                                                                                              |
| --------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| CSS composition       | `styles/main.css`                                         | Ordered import graph                                                                                               |
| Design tokens         | `styles/variables.css`, `styles/variables-components.css` | Foundations; component recipes and technology tag colors                                                           |
| Browser bootstrap     | `scripts/main.js`                                         | Feature initialization and service-worker registration                                                             |
| ESM loading           | `scripts/package.json`                                    | Module marker used by Node and Jest                                                                                |
| Shared DOM formatting | `scripts/modules/project-card-formatting.js`              | Escaping, icons, technology classes                                                                                |
| Recruiter features    | `scripts/modules/recruiter-*.js`                          | Role proofs, interactions, mobile actions                                                                          |
| Timeline              | `scripts/modules/timeline.js`                             | Binds the server-rendered `lib/cards/timeline*.js`                                                                 |
| Disclosures           | `scripts/modules/disclosure.js`                           | Shared geometry animation and toggle binding                                                                       |
| Theme contract        | `scripts/modules/theme.js`                                | Dark-only compatibility behavior                                                                                   |
| Lab demos             | `scripts/modules/lab-*.js`, `styles/lab*.css`             | Bind `lib/cards/lab*.js`; shared helpers in `lab-shared.js`, primitives in `lab-controls.css` and `lab-output.css` |

## CONVENTIONS

- Preserve CSS import order; cascade order is part of feature behavior.
- Keep component changes aligned with CJK, print, forced-color, and reduced-motion styles.
- Compose feature `init*` functions in the bootstrap rather than adding competing entry points.
- Bootstrap isolates initializer failures and marks `data-js-ready` only when every initializer succeeds.
- Dynamic text must be escaped before DOM insertion.
- Preserve keyboard operation, focus restoration/trapping, and ARIA state for overlays.
- Locale data and labels must remain aligned across KO, EN, and JA modules.
- Imported `*-data.js` modules are materialized content inputs; they are not a new code-source location.
- `__SKILL_DATA__` is injected by the build and declared in `scripts/client-globals.d.ts`.
- Skills, the career timeline and every disclosure control are server-rendered; modules bind to them and never replace them. Content collapses only under the `html.js` CSS selector (for example `styles/timeline-card.css`), so it stays reachable without JavaScript.

## ANTI-PATTERNS

- Do not add one-off visual values outside `styles/variables.css` and the existing token system.
- Do not restore a light-mode/localStorage theme path alongside the dark-only contract.
- Do not expose browser globals unless the bootstrap deliberately owns the public action.
- Do not initialize the same feature independently from multiple modules.

Parent: [../AGENTS.md](../AGENTS.md)
