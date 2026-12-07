---
name: morning-brief
description: Give the user their day in a few spoken sentences ("brief me", "what's on today") from their Google Calendar, the email in their primary inbox that needs them, what agent sessions and syncs did overnight, and their quarter's priorities.
version: 1.0.0
trigger:
  - "brief me"
  - "morning brief"
  - "daily brief"
  - "what's on today"
  - "what's my day look like"
  - "anything i need to know"
  - "what did i miss"
integrations:
  - google-workspace
  - vault-sqlite-fts5
inputs:
  - name: focus
    description: 'Optional: "calendar", "email" or "overnight" to answer just that part'
    required: false
output_artifact: "~/.hermes/agentic-os/brief.json (also shown on the Console's Today page and Brain view)"
frequency: daily at 6:30 (scheduled refresh) and on-demand
pack: ceo
---

## When to run

The first thing in the day, or after a long stretch heads-down. One look at the day replaces opening the calendar, the inbox and every tool that ran overnight.

## What you'll get

Three to five spoken sentences: what's next on the calendar, what email needs you, what finished overnight, and the quarter's top priority when one is set. The full version is on the Console's Today page.

## Steps

`B` below is:

```bash
python "{{AGENTIC_OS_DIR}}/scripts/daily_brief.py"
```

1. **Build it.** `B --text` rebuilds from Gmail and Calendar (a few seconds) and prints the brief. `B --cached --text` is instant when the 6:30 refresh already ran today and the user just wants it again.
2. **Say the headline**, the first line, as it is. Add one sentence from the rest only if it matters: a meeting in the next hour, an email from a person (not a newsletter), a session that failed.
3. **Focus requests.** "What's on my calendar?" → the Today line. "Any email I need to deal with?" → the Email line. "What happened overnight?" → sessions and memory sync.
4. **If Google isn't connected,** the brief says so. Offer to connect it (Hermes' `google-workspace` skill, Gmail and Calendar only via `scripts/google_connect.py`).
5. **Follow-ups are separate requests:** reading an email in full, drafting a reply, moving a meeting. Use `google-workspace` for those and confirm before sending or changing anything.
6. **Habits and the hard thing.** The headline ends with the habit check-in from `scripts/habits.py` (`HB` = `python "{{AGENTIC_OS_DIR}}/scripts/habits.py"`): the hard thing (the keystone habit) first, then at most two short lines: habits left unlogged yesterday, a never-miss-twice nudge for anything that slipped, Monday's weekly recap, or what's on today. Log the answers by voice and say back only the one line `HB` prints:
   - Yesterday: yes → `HB done "<habit>" --yesterday` (the hard thing is `"hard thing"`), no → `HB miss "<habit>" --yesterday --why "<reason if given>"`, rest day → `HB rest "<habit>" --yesterday`.
   - Today: "I drank 3 glasses" → `HB log water 3`; "30 minutes of reading" → `HB log reading 30`; "I did the gym" → `HB done gym`; a checklist step → `HB step "<habit>" "<step>"`; a slip on a quit habit → `HB slip "<habit>" [amount]`.
   - Setup: "my hard thing is X" → `HB add "X" --keystone` (or `--quit` to stay off it); new habits with `HB add` (`--count N`, `--minutes N`, `--steps a,b`, `--quit --limit N`, `--days mon,wed`, `--per-week N`, `--every N`, `--time morning|afternoon|evening`, `--group G`, `--remind 07:30`, `--cue/--reward/--routine` for a quit habit's swap); change with `HB edit "<habit>" ...`; `HB archive|restore|delete "<habit>"`.
   - "I'm on vacation until Friday" → `HB vacation <from> <to>`; "I'm back" → `HB vacation off`. "What's left today?" → `HB evening`. "How am I doing?" → `HB stats` (summarise in a sentence or two). "Stop asking about the hard thing" → `python "{{AGENTIC_OS_DIR}}/scripts/hard_thing.py" off`.
   State is local only: `~/.hermes/agentic-os/habits.json`; the Habits page (`/habits`) shows the same data.

## Rules

- Read-only. The brief never sends, archives or changes anything. The only thing it writes is the habit log, and only when the user answers.
- "Needs you" is unread mail in the primary inbox from the last two days. Don't read out promotions or newsletters.
- Keep spoken briefs under 20 seconds.

## Output format

```
Good morning. 3 events today; next is Investor call at 10 AM. 2 unread in your primary inbox; latest from Sarah Kim: Contract redlines. Codex finished Preview dark mode. Yesterday's hard thing was two hours of deep work before noon. Did you do it? Say yes and that's 6 days straight.
```

## Example output (truncated)

```
Good afternoon. Your event today is done. Inbox clear. Codex finished Preview recent addresses.
```
