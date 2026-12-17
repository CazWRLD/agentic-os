# Dark Horse visual redesign: "Phosphor"

Source material: two Bennett Spooner reels torn down by sibling threads
(`scratch/reel_ui1/REPORT.md` = FounderOS desktop, `scratch/reel_ui2/REPORT.md` = Bennett OS V3
"operator mode"). Both downloads worked; nothing is missing.

## Brief (revised)

**Keep the layout, redo the design.** Nothing moves: same sidebar, same pages, same panels in the
same places, same navigation. The redesign is visual only (colour, type, spacing, borders,
surfaces, icons, backdrop, hover/focus, micro-motion, status indicators, `//` eyebrows) plus a few
low-risk additions that slot into spots that already exist.

The first pass added two pages (Control room, Spend) and two nav entries. Those were layout
changes, so they are **reverted** and listed below as candidates for later.

## Direction

The user's identity is a lo-fi "hent watchdogs" terminal: green phosphor on near-black, VT323
for display, Space Mono for text. Reel 2 is that identity done well (all-mono, hairline boxes,
`// KICKER` headings, graph-paper canvas, "systems live" footer), so Dark Horse pushes further
in that direction. Reel 1's glass-over-oil-painting look fights the identity and is skipped.

Nothing is taken away: the earlier looks stay as selectable themes (Settings → Look, or the
palette button in the sidebar footer, which used to be the light/dark toggle).

| Theme | What it is |
|---|---|
| **Phosphor** (default) | green on green-black, VT323 + Space Mono, 3 px radius, grid + faint scanlines |
| **Amber** | the same terminal in amber phosphor |
| **Mission** | the previous navy/violet look in Inter, unchanged |
| **Light** | the previous light look, unchanged |

## Shared tokens

One token set in `app/globals.css`, per theme class on `<html>`:
`--bg-page/-surface/-elevated/-inset`, `--fg-primary/-secondary/-dim`, `--accent-base/-dim/-glow`,
`--status-ok/-warn/-err/-info` (+ `-dim`), `--border-default/-subtle/-strong`, `--on-accent`,
`--radius`, `--glow-rgb`, `--font-body/-display/-code`. Components already paint with
`hsl(var(--token))`, so Chat, threads, Projects, Learning Station and the browser panel restyle
without per-file edits. In the terminal themes, the Tailwind palette classes the app uses for
status (emerald, amber, red, cyan, sky, violet, fuchsia) are remapped onto the status tokens, so
nothing off-theme (violet, sky blue) is left, including inside the Learning Station, whose files
belong to another thread and were not edited.

## What changed, by surface (no element moves)

| Reel pattern | Where it lands |
|---|---|
| R2 G1/G4/G5 mono type, hairline panels, 0-4 px radius, no shadows | Phosphor/Amber tokens; cards get a hairline box with phosphor corner ticks and `▸ SECTION` titles |
| R2 G7 graph-paper grid (+ R1's faint scanline) | static page backdrop in the terminal themes (no animation, no per-frame cost) |
| R2 G3 `// KICKER` + display H1 with blinking block cursor | every page title, automatically: `components/page-kicker.tsx` tags the page's `h1`, CSS draws `// group / page` above it and the VT323 title with cursor. No page file edited |
| R2 G2 nav: active item is a bordered, lit box | sidebar active link gets a hairline box and a phosphor left edge; hover shows the hairline |
| R2 G2 "0/21 systems live" footer | **systems line** under the existing Hermes card: `4/4 SYSTEMS LIVE`, four pips (console, gateway, model chain, outbox) and the check time, from `/api/health?full=1` once a minute |
| R1 P5 per-card status footer | **reply footer** on every finished reply, at the end of the existing Copy / Retry row: `opus-5.5 · 923k tok · $0.68 · 4m 02s`, looked up by run id in Hermes' own `state.db` (each API run is a session named after the run) |
| R2 G6 ambient radial glow | each Projects pane is lit faintly from the top in its own project colour; the focused pane a little brighter |
| R2 "pills use bordered selected states" | prompt chips and filter pills take square corners and glow on hover |
| R2/R1 accent buttons | solid accent buttons become lit outlines (an `[ OK ]` key) that fill on hover |
| R1 P15 hierarchy | tiny uppercase labels, VT323 numbers and markdown headings, green list markers |
| focus / hover / motion | accent focus ring everywhere, glow on the focused field, phosphor caret, 1 px press on buttons, glowing status dots, footer fades in; motion stops under `prefers-reduced-motion` |
| breadcrumb | `dark-horse / chat` in mono, current page lit |

Kept from the first pass because they change no layout: Ctrl+1..4 jumps (Chat, Projects, Learn,
Brain) with faint hints beside those links; slash filters in the existing thread search box
(`/running /waiting /done /failed /stopped /idle /resolved /project`); the Chat header keeping
its controls on one line beside an open browser panel; the Look card in Settings.

`components/page-header.tsx` stays: the Steer page (another thread's work) uses it. It marks
itself `data-no-kicker` so the automatic eyebrow doesn't draw a second `//` line there.

## Deferred candidates (pick any for a later pass)

| Candidate | From | What it would be | Why not now |
|---|---|---|---|
| **Spend panel** | R1 P9/P10/F3 | cost from `state.db`, 7/30/90 d chart, per-model and costliest-session tables | a new page; built once in the first pass (commit `948895d`), easy to bring back |
| **Control room / running-agents strip** | R1 P6/F2, R2 F10 | Celeste "conductor" card, crew strip of running / waiting / done threads, health sweep | a new page; also in `948895d` |
| **Skill detail panel** | R2 F8 | SOP drawer per skill with steps and an autonomy ladder | skills carry no autonomy metadata yet |
| **Vault dashboard** | R2 F7 | "the brain in numbers": notes, links, hubs, query box | a new page or panel |
| **Capture bar** | R2 F1 | one-line capture that files into the vault | needs a decision on where captures land |
| **Brain map** | R1 P8, R2 F3-F4 | radial agent/department map with drill-down | a new view; Brain already has a 3D graph |
| **Org chart** | R2 F9 crews | departments and agent crews | business feature, low value for one user |
| Nav rail swap, thread-tree sidebar | R1 P1/P2 | icon rail and nested thread tree | layout changes, out of scope |
| Live Claude/Codex terminals on a canvas | R1 P3/F1 | xterm + node-pty | heavy native dependency |

## Performance and access

- No new pages, no new client libraries; the only new client code is two tiny components
  (page eyebrow, reply footer). The reply footer batches every visible reply into one request
  and caches finished runs for the Console's life; `state.db` is opened read-only.
- The backdrop and every effect are static CSS (gradients, box-shadows); no WebGL or canvas.
- Every control keeps its button/link semantics; the systems line is a `role="status"` with a
  spoken summary; focus rings are visible in every theme.
- No keys anywhere: the health check reports only states.
