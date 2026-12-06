# Stimgraph Design System

Stimgraph is a **Personal Research Atlas**: a quiet, tactile instrument for reading saved posts, perusing topics, discovering similar creators, and extracting legible concept maps.

## 1. Design Principles

1. **Reading first, graph second.** Body prose, excerpts, and evidence must be effortless to scan and read (`60–65ch` measure, `1.65–1.75` line-height, clean modern sans typography). Never sacrifice readability for novelty.
2. **One surface language across every view.** Tables, topic atlases, creator profiles, 2D concept maps, and the 3D globe share a single semantic token layer and dark/light polarity—never separate one-off palettes.
3. **Honest provenance at a glance.** Saved bookmarks, inferred overlap, Scout suggestions, Demo records, and Shared capsules must remain visually distinct:
   - **Saved evidence:** solid hairlines and primary foreground ink.
   - **Overlap / affinity:** dashed hairlines.
   - **Scout suggestions (not saved):** cyan diamond (`◇`) and cyan accent (`--cyan-text`), never mixed into saved counts.
   - **Demo collection:** warm gold indicator (`--gold`).
   - **Shared / combined capsules:** seed blue (`--seed`) with highlighted bridges.
4. **Restrained tactile craft.** Optional 1-bit / 16×16 pixel-art icons and deterministic 8×8 topic/creator sigils add warmth and instant spatial recognition, while keeping all text in crisp modern typefaces.

## 2. Color & Surface Tokens

All colors are defined once in [app/globals.css](../app/globals.css) under `:root`, `html[data-theme='dark']`, and `html[data-theme='light']`. Component styles must consume semantic tokens rather than raw hex or `rgba(127,127,127,...)` literals.

| Token | Dark (Obsidian Ink) | Light (Archival Paper) | Role |
| --- | --- | --- | --- |
| `--bg` | `#0b0c0b` | `#f5f4ef` | Primary application canvas |
| `--bg-panel` | `#111312` | `#eceae2` | Cards, panels, palette dialog |
| `--bg-elevated` | `rgba(17, 19, 18, 0.94)` | `rgba(255, 255, 252, 0.94)` | Sticky toolbars, floating decks |
| `--fg` | `#f2f2ee` | `#111210` | Primary text & active chip fill |
| `--fg-soft` | `#d8d9d4` | `#222420` | Body reading text |
| `--muted` | `#838680` | `#5d605a` | Secondary labels & timestamps |
| `--line` | `rgba(242, 242, 238, 0.08)` | `rgba(17, 18, 16, 0.10)` | Structural hairline borders |
| `--line-strong` | `rgba(242, 242, 238, 0.15)` | `rgba(17, 18, 16, 0.18)` | Interactive inputs & active borders |
| `--accent` | `#9cd4be` | `#2d6a5a` | Primary interactive highlight, active trails, focus rings |
| `--accent-dim` | `#6e9386` | `#4f7268` | Eyebrows, connector metadata, quiet paths |
| `--cyan` / `--cyan-text` | `#7ee0ff` / `#7ee0ff` | `#0a6a82` / `#0a6a82` | Exclusively reserved for Grok Scout suggestions |
| `--gold` | `#d2b87c` | `#8c6d23` | Demo status indicator & source highlights |
| `--seed` | `#8db8ff` | `#2d5fa8` | Imported / shared capsule nodes |
| `--warn` | `#d4624f` | `#b53d2a` | Destructive actions & errors |

## 3. Typography

| Role | Font Family | Size / Weight | Tracking / Notes |
| --- | --- | --- | --- |
| UI & Reading Body | `--sans` (`Instrument Sans`, system-ui) | `13–14px` / `400–500` | `line-height: 1.6–1.75` for saved posts |
| View Headings | `--sans` | `clamp(18px, 2vw, 28px)` / `500` | Tight display tracking (`-0.035em`) |
| Eyebrows & Badges | `--hud` (`IBM Plex Mono`, monospace) | `9px` / `500` | Uppercase, `0.12–0.16em` tracking |
| Counters, Dates & Keys | `--hud` | `10–11px` / `400–500` | Always `font-variant-numeric: tabular-nums` |

## 4. Spacing, Radii & Motion

- **Grid:** `4px` base unit (`--space-1: 4px` through `--space-6: 24px`).
- **Radii:** `--radius-sm: 4px` (badges, `<kbd>`), `--radius-md: 6px` (buttons, inputs, rail items), `--radius-lg: 10px` (panels, modals, cards), `--radius-pill: 999px` (topic chips).
- **Focus:** Every interactive control uses `:focus-visible` with `--accent` outline or ring; never remove focus outlines without a high-contrast replacement.
- **Motion:** Subtle, functional transitions (`140–180ms ease`). All animations and transitions disable automatically under `@media (prefers-reduced-motion: reduce)`.

## 5. Component Patterns

### Topic & Provenance Chips
- **Default chip (`.bm-chip`):** Pill border (`--line-strong`), tabular count in `<small>`, hover highlights border to `--accent`.
- **Active chip (`.bm-chip.on`):** Explicit `background: var(--fg)`, `border-color: var(--fg)`, and `color: var(--bg)` for guaranteed contrast in both dark and light themes (covered by `lib/bm-chip-style.test.ts`).
- **Provenance markers:**
  - Jev topic (`jev-*`): leading `◆` glyph.
  - Keyword fallback (`kw-*`): dashed border.
  - Grok / hashtag topic: solid border.

### Status Pills
- **Demo:** gold dot (`--gold`) + `DEMO` label.
- **Live:** pulsing accent dot + saved count.
- **Scout:** cyan rotated square (`◇`) + `SCOUT` label.

## 6. Target Information Architecture

Upcoming UI iterations converge the app onto four interconnected spaces sharing a single docked split-pane Reader:

1. **Desk (Read & Review):** Keyboard-first split-pane bookmark reader (`j`/`k` triage, full inline post text, clickable topics, author links, quick why-saved intent tags).
2. **Topics (Atlas):** Co-occurrence topic cards with pixel sigils, neighbor bridges, top voices, and inline topic dossiers.
3. **Voices (Similar Creators):** Saved creator directory powered by `authorAffinities` + clearly separated Scouted voices and `.stimgraph` graph overlays.
4. **Maps (Concept Map Studio):** Static-settled 2D concept map extraction (single-concept maps, visual `A → B` bridges, pinned trajectories, SVG/Markdown export) with the 3D Globe available as an optional view toggle.
