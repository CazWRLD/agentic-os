---
name: screen-polish
description: Take a rough or AI-looking screen to a finished design in clear steps, saved in Polish in Dark Horse with a before/after and the reason for each change.
version: 1.0.0
trigger:
  - "polish this screen"
  - "make this look professional"
  - "this looks like AI made it"
  - "clean up this design"
  - "redesign this page"
  - "polish my app"
integrations:
  - agentic-os-console
inputs:
  - name: screen
    description: A polish id, a screenshot, an HTML file or a link
    required: true
output_artifact: "~/.hermes/agentic-os/polish/<id>/ (through the Console)"
frequency: on-demand
pack: cpo
---

## When to run

The user has a screen that works but looks rough, busy or machine-made, and wants it to look like a careful designer finished it.

## What you'll get

A polish: the screen as it was, then one saved version per step with what changed and why. The user plays the steps, compares any two and copies the final code.

## Steps

1. Read it: `node "{{AGENTIC_OS_DIR}}/scripts/polish.mjs" show <id>`. No polish yet? Make one with `new --title "…"` and `--image`, `--html` or `--url`.
2. Look at the screen. Open the screenshot with your vision tool, or open the link in your browser. If you can't see it, say so and stop.
3. If there are no screens yet, rebuild it as it is now, flaws included, as one HTML file: `step <id> before.html --name Before --size 1280x800` (use the screen's real size). Same words, same numbers, same layout. This is the honest "before".
4. Before you change anything, write down for yourself: who uses this screen, the one question it must answer, and the one action they take.
5. Make one version per step below, each built on the last. Skip a step that has nothing to fix. After each one run `step <id> <file.html> --name "<step>" --changes <changes.json>` so the user sees it arrive.
6. Compare the last version with the first. If anything the user needs was lost, put it back.
7. Tell the user in two or three sentences what made the biggest difference. Give the link `/polish/<id>`.

### The order

1. **Spacing.** Put every gap and margin on steps of 8 (4 inside small parts). Things that belong together sit closer than things that don't. Line up left edges. Give the page one margin.
2. **Colour.** One background, one surface, two or three text shades, one accent. The accent goes to the main action and the data that matters, nowhere else. Status colours only where there is a status. Start from what the product is about; purple-to-pink gradients and neon on black are the default look to get away from. Body text needs 4.5:1 contrast.
3. **Type.** One typeface, two at most. Four sizes. Weight marks titles and key numbers only. Numbers that line up use tabular figures. Lines of reading text stay under about 70 characters.
4. **Shape.** Two corner sizes: one for containers, one for controls. A thin line or a shift in tone separates things; keep shadows for what floats. Replace emoji with one set of simple line icons drawn as inline SVG, and drop icons that say nothing. No card inside a card inside a card.
5. **Words.** Titles say what is there. Buttons name what they do. Cut greetings, cheering and filler. Say the fact with its unit and its comparison. Keep the user's own terms.
6. **The point.** Make the one question from step 4 answerable at a glance: the right chart with the answer as its title, direct labels, one thing emphasised and the rest calm. This is where the screen gets its character.

### Rules

- Never invent data. Every number and name in the last version was on the screen at the start, or follows from it by arithmetic. If a better design needs a fact you don't have, leave it out and tell the user.
- Keep every function. If you hide or merge something, list it as a change.
- Each file is the whole screen in one HTML file with its CSS inside. No scripts, no links to outside fonts, images or styles: they won't load. Pictures go in as `data:` images. Use fonts that are on the computer.
- Keep class names the same from step to step, so changes can be pointed at.
- The changes file is a JSON list, two to five per step: `[{"what":"Cards share one inner margin","from":"13 19 17 15","to":"16","why":"…","at":".stat"}]`. `at` is a CSS selector in that step's page. `from` and `to` must be the real values. Write `what` in plain words.
- Don't copy another company's design, logo or pictures.
- Changing the user's real project is a separate job. Do it only when they ask.
