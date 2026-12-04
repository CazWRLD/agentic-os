/**
 * The browser panel's screenshot that goes with a chat message (the user's own,
 * signed-in view of the page beside the chat), sent to Hermes as a native image
 * part so the model sees the pixels, not just the page's text.
 *
 * The picture lives only in memory for that one message. Hermes keeps its own
 * copy of inline images while a run works (<profile>/cache/documents/native-inputs/
 * <sha256 of the image>/), and a failed request can be dumped with the image in it
 * (<profile>/sessions/request_dump_<run id>_*.json); once the turn ends both are
 * removed here, so no screenshot outlives its message. Nothing touches the vault.
 */

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hermesHome } from "./hermes-profile";

/** Biggest screenshot accepted (decoded). The panel sends ~1280px JPEGs, well under this. */
const MAX_BYTES = 4 << 20;

/** A screenshot data URL the chat accepts (JPEG, PNG or WebP, under 4 MB), else null. */
export function panelShot(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(raw);
  if (!m) return null;
  return Math.floor((m[2].length * 3) / 4) <= MAX_BYTES ? raw : null;
}

/** What the model is told about the picture (added to the turn's instructions). */
export const PANEL_SHOT_NOTE =
  "\n\nSCREENSHOT: the user's message comes with an image of the browser panel beside the chat, exactly as they see it right now, " +
  "in their own browser where they're signed in. Your own browser and any page text above can't see what they see (sites like Instagram " +
  "show your browser only a sign-in wall), so when they ask about \"this\", what's on screen, or the page, answer from the image. " +
  "Say what you can actually make out in it; don't guess at what's cut off.";

/** Remove every copy Hermes kept of this screenshot once the turn is over. */
export function forgetPanelShot(image: string, runId: string | null) {
  try {
    const home = hermesHome();
    const data = Buffer.from(image.slice(image.indexOf(",") + 1), "base64");
    const sha = createHash("sha256").update(data).digest("hex");
    rmSync(join(home, "cache", "documents", "native-inputs", sha), { recursive: true, force: true });
    if (!runId || !/^[\w-]+$/.test(runId)) return;
    const dumps = join(home, "sessions");
    for (const f of readdirSync(dumps)) {
      if (!f.startsWith(`request_dump_${runId}_`)) continue;
      const p = join(dumps, f);
      const raw = readFileSync(p, "utf8");
      if (raw.includes("data:image/")) writeFileSync(p, raw.replace(/data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+/g, "[panel screenshot removed]"));
    }
  } catch { /* nothing to clean */ }
}
