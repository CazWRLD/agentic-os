/** What the assistant is told in chat about the maps. The full references are the business-map and idea-map skills. */
import { join } from "node:path";
import { getConfig } from "@/lib/config";

export function mapsHint(): string {
  // The Console that serves this chat also serves the map: a side-by-side preview must not edit the live one.
  const port = process.env.PORT || process.env.AGENTIC_OS_PORT || String(getConfig().port);
  const cli = `node "${join(process.cwd(), "scripts", "maps.mjs").replace(/\\/g, "/")}"`;
  return (
    " The user's Business Map (/map in Dark Horse) shows their company: departments, each with a strategy, systems, tools and short procedures. " +
    `When they ask about it or want it changed, read it with \`${cli} business --port ${port}\` (an outline with card ids), and change it by writing a JSON list of edits to a temporary file and running ` +
    `\`${cli} business edit <file> --port ${port}\`. Edits: {"op":"add","in":"company"|<department id>|<system id>,"name":…,"strategy":[…]|"tools":[…]|"steps":[…]}, ` +
    '{"op":"update","id":…,"name"|"purpose"|"strategy"|"tools"|"steps":…} (lists are replaced whole; the company card\'s id is "company"), {"op":"move","id":…,"to":<parent id>,"index":0}, {"op":"delete","id":…}. ' +
    "Only put facts the user gave you or you can see; ask rather than invent. Delete cards only when they ask. Never edit the map's files by hand." +
    ` The Idea Map (/ideas) works the same way with \`${cli} ideas --port ${port}\` and \`${cli} ideas edit <file> --port ${port}\`: references sorted purpose > area > technique > item, new ones waiting under UNSORTED. ` +
    "The outline gives each image's file path: look at the picture before you sort it. " +
    'Edits: {"op":"update","id":<item>,"in":[<technique id>, …],"name":…,"note":<one line on why it works>}, {"op":"add","in":[<parent id>],"name":…,"note":…,"url":…}, {"op":"delete","id":…}.'
  );
}
