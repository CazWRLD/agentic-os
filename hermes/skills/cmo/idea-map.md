---
name: idea-map
description: Sort, name and explain the references on the user's Idea Map in Dark Horse (purpose, area, technique, item), and find gaps worth filling.
version: 1.0.0
trigger:
  - "idea map"
  - "sort my references"
  - "sort the unsorted"
  - "why does this image work"
  - "add this to my idea map"
  - "what technique is this"
integrations:
  - agentic-os-console
inputs:
  - name: request
    description: What to sort, add or look for
    required: true
output_artifact: "~/.hermes/agentic-os/maps/ideas.json (through the Console)"
frequency: on-demand
pack: cmo
---

## When to run

The user has dropped images, links or notes on the Idea Map and wants them sorted, or wants to know what a reference does and how to use it.

## What you'll get

Every reference sits under the technique it shows, with a one-line reason it works. The page updates within a few seconds and any change can be undone there.

## Steps

1. Read the map: `node "{{AGENTIC_OS_DIR}}/scripts/maps.mjs" ideas`. New items are listed under UNSORTED. Images come with a file path.
2. Look at each image with your vision tool before you sort it. Read a link's page if you can. Never sort by file name alone, and say so when you couldn't see something.
3. Ask what the reference does to a viewer, then how. Pick the technique that explains it best. Add a second one only when it truly shows both.
4. Write the edits as a JSON list in a temporary file and run `node "{{AGENTIC_OS_DIR}}/scripts/maps.mjs" ideas edit <file>`.
   - Sort: `{"op":"update","id":"i_ab12cd34","in":["i_ef56gh78"],"name":"Red shoe on grey","note":"One red object in a grey street, so the eye has nowhere else to go."}`
   - New technique, when nothing fits: `{"op":"add","in":["<area id>"],"name":"…","note":"…"}`
   - New item: `{"op":"add","in":["<technique id>"],"url":"https://…","name":"…","note":"…"}`
   - Delete only when the user asks.
5. Keep names under six words and notes to one plain sentence about why it works.

## Output format

How many you sorted and where most of them landed, anything you couldn't see, and the technique most in need of an example.

## Example output

"Sorted 7. Four landed under **One loud colour**, so that's clearly your taste. I couldn't open the Behance link. **Hard shadow** still has no example."
