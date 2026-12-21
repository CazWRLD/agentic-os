---
name: business-map
description: Read, fill in and change the user's Business Map in Dark Horse (company, departments, strategies, systems, tools and short procedures) from chat.
version: 1.0.0
trigger:
  - "business map"
  - "map my company"
  - "add a department"
  - "write down how we do"
  - "put that procedure on the map"
  - "what's missing on my map"
integrations:
  - agentic-os-console
inputs:
  - name: request
    description: What to read or change, in the user's words
    required: true
output_artifact: "~/.hermes/agentic-os/maps/business.json (through the Console)"
frequency: on-demand
pack: ceo
---

## When to run

The user wants to see, fill in or change how their company runs: who owns what, which tools each part uses, and the steps for work that repeats.

## What you'll get

The change shows on the Business Map page within a few seconds. Every change can be undone from the page.

## Steps

1. Read the map first: `node "{{AGENTIC_OS_DIR}}/scripts/maps.mjs" business`. It prints an outline with an id in brackets after each card.
2. If facts are missing, ask for them: one department at a time, two or three short questions. Never invent tools, people, numbers or steps.
3. Write the edits as a JSON list in a temporary file, then run `node "{{AGENTIC_OS_DIR}}/scripts/maps.mjs" business edit <file>`. All edits land, or none do and it says which one failed.
   - Add: `{"op":"add","in":"company","name":"Support","strategy":["Answer within a day"]}`. Put a system in a department with `"tools":["Gmail"]`, and a procedure in a system with `"steps":["…"]`.
   - Change: `{"op":"update","id":"s_ab12cd34","tools":["Stripe","Xero"]}`. A list replaces the whole old list, so include what should stay. The company card's id is `company` and takes `name` and `purpose`.
   - Move: `{"op":"move","id":"s_ab12cd34","to":"d_ef56gh78","index":0}`.
   - Delete: `{"op":"delete","id":"p_ab12cd34"}`, only when the user asks for it.
4. Keep procedures short: three to six steps, each one action, in the user's own words.
5. Took a wrong turn? `node "{{AGENTIC_OS_DIR}}/scripts/maps.mjs" business undo` takes back the last set of edits.

## Output format

Say in a sentence or two what changed and where, then the one gap most worth filling next.

## Example output

"Added **Refunds** under Finance with your four steps, and Stripe as its tool. Operations still has no supplier list. Want to do that next?"
