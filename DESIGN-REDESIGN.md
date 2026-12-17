# Dark Horse interface redesign: "Operator mode"

Source material: two Bennett Spooner reels torn down by sibling threads
(`scratch/reel_ui1/REPORT.md` = FounderOS desktop, `scratch/reel_ui2/REPORT.md` = Bennett OS V3
"operator mode"). Both downloads worked; nothing is missing.

## Direction

The user's own identity is a lo-fi "hent watchdogs" terminal: green phosphor on near-black,
VT323 for display, Space Mono for text. The shipped Console had drifted to a navy/violet
"mission control" look in Inter. Reel 2 is all-mono, hairline boxes, `// KICKER` headings and a
graph-paper canvas, which is the user's identity done well, so the redesign moves Dark Horse
back to green phosphor and borrows reel 2's structure. Reel 1's glass-over-oil-painting look
is skipped (it fights the identity); its functional ideas (spend, running agents, usage widget)
are adopted.

Nothing is taken away: the old looks stay as selectable themes.

| Theme | What it is |
|---|---|
| **Phosphor** (new default) | green on green-black, VT323 + Space Mono, 3 px radius, grid + faint scanlines |
| **Amber** | the same terminal in amber phosphor (reel 1 F9, "alternative phosphor colours") |
| **Mission** | the previous navy/violet look in Inter, unchanged |
| **Light** | the previous light look, unchanged |

Everything is driven by one token set in `app/globals.css` (`--bg-*`, `--fg-*`, `--accent-*`,
`--status-*`, `--border-*`, plus new `--font-body`, `--font-display`, `--font-code`,
`--radius`). Components already paint with `hsl(var(--token))` (about 1,950 uses), so Chat,
threads, Projects, Learning Station and the browser panel restyle without per-file edits.
Tailwind's `dark:` variant now means "any theme except Light".

## Patterns adopted and where they land

| Reel pattern | Verdict | Dark Horse mapping |
|---|---|---|
| R2 G1/G4/G5 mono, hairline panels, navy-black base | adopt, restyled green | Phosphor/Amber themes |
| R2 G7 graph-paper grid, R1 P14 alt "faint scanline" | adopt | page backdrop in terminal themes (static CSS, no animation cost) |
| R2 G6 ambient radial glow | adopt | soft accent glow behind the page and the Control room hero |
| R2 G3 `// KICKER` + mono H1 with blinking block cursor | adopt | `components/page-header.tsx`, used by the new pages; top bar breadcrumb becomes `dark-horse / chat` |
| R1 P1 nav with ⌘1..5 hints | adopt | Ctrl+1..6 (Chat, Projects, Learn, Brain, Control room, Spend) with hints in the sidebar |
| R1 P11 / R2 G2 grouped sidebar + "systems live" footer | adopt | existing groups kept; brand reads `DARK HORSE · OPERATOR MODE`; footer shows gateway, model and 30-day spend |
| R1 P9 usage mini widget | adopt | spend line in the sidebar footer, links to Spend |
| R1 P10/F3 Usage sheet (top pick) | adopt | new **Spend** page `/spend`: cost from Hermes' local `state.db` session log, 7/30/90 d, Cost/Tokens, KPI row (sessions, tokens, cache read, cache writes, output, est. cost), per-model and per-session tables with inline bars, auto-refresh every 5 min |
| R1 P6/F2 running-agents strip, R2 F10 conductor card | adopt | new **Control room** `/control`: Celeste "conductor" card with an inline ask box, then a crew strip of running / waiting / finished threads and project tasks with status dots |
| R1 F5 / R2 F14 health checks ("Doctor") | adopt | Control room **Systems** grid: Console, Hermes gateway, model chain, Ollama, vault, voice key (presence only), outbox |
| R2 F7 "the brain in numbers" | adopt | Control room **Vault** card: notes, links, groups, most-linked notes, query box + try chips that ask Celeste |
| R1 P13/F7 slash-filter search | adopt | thread search takes `/running /waiting /done /failed /stopped /idle /resolved /project` tokens (lib/thread-filter.ts). Reel 2's `/` hotkey is not used: `/` already opens the voice dock's text box |
| R1 P5 per-card status footer | adopt (light) | the crew cards carry state, elapsed time and plan progress; per-thread cost needs a thread-to-session link Hermes does not record yet |
| R1 P15 hierarchy (tiny uppercase labels, big numbers) | adopt | `.kicker` and VT323 `.data-callout` numbers |
| R1 P17 chart hover band + tooltip, live counters | adopt | Spend chart tooltip; crew counters |

Also fixed on the way: the Chat header no longer wraps or overlaps "Main" when the browser
panel narrows it (seen in the "before" Learn screenshot).

## Deferred or skipped, and why

| Item | Why |
|---|---|
| R1 P3/F1 infinite canvas of real Claude/Codex terminals (xterm + node-pty) | heavy native dependency and a new process model; Projects already gives 3 side-by-side panes |
| R1 P8 / R2 F3-F4 radial org map and drill-down trees | eye candy; the Brain page already has a 3D graph. Worth a later pass as a "radar" on the Control room |
| R2 F8 SOP drawer with autonomy ladder | skills have no autonomy / "breaks into" metadata yet; needs a skill-format change first |
| R2 F1 capture bar | Sources already ingests; a capture bar is a small follow-up once the user picks where captures land |
| R1 P14 glass over a painting, R1 F8 multi-machine, R2 F9 personas, business modules, social/finance dashboards | public-product or business features, or they fight the identity |

## Performance and access

- New pages are server-rendered shells; the Spend chart (recharts) is loaded with `next/dynamic`
  only on `/spend`. No WebGL, no animated canvas, the backdrop is static CSS.
  The blinking cursor and pulses stop under `prefers-reduced-motion`.
- All new controls are real buttons/links with visible `:focus-visible` rings in the accent colour.
- The spend API opens `state.db` read-only and caches for 60 s; the vault numbers cache for 2 min.
- No keys are read into the browser: the voice check reports only whether a key is configured.
