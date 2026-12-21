/** What the assistant is told in chat about Polish. The design rules are the screen-polish skill, printed by `rules`. */
import { join } from "node:path";
import { getConfig } from "@/lib/config";

export function polishHint(): string {
  // A side-by-side preview must not write to the live one, so the port is always this Console's own.
  const port = process.env.PORT || process.env.AGENTIC_OS_PORT || String(getConfig().port);
  const cli = `node "${join(process.cwd(), "scripts", "polish.mjs").replace(/\\/g, "/")}"`;
  return (
    " Polish (/polish in Dark Horse) takes a rough screen to a finished one in steps the user can play back and compare. " +
    `When they ask you to polish, clean up or redesign a screen, first run \`${cli} rules\` and follow it: it has the design rules, the order of steps and the commands. ` +
    `Add \`--port ${port}\` to every other polish command.`
  );
}
