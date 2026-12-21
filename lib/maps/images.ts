/** Pictures dropped on the Idea Map: ~/.hermes/agentic-os/maps/images/<id>.<ext>. */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { IMAGE_NAME } from "./ideas";
import { imagesDir } from "./store";

export const MAX_IMAGE = 15 << 20;
export const IMAGE_TYPE: Record<string, string> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif" };

/** The real type, from the file's own first bytes (never its name). */
export function imageKind(b: Buffer): string | null {
  if (b.length < 16) return null;
  if (b.readUInt32BE(0) === 0x89504e47) return "png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "webp";
  if (/^GIF8[79]a/.test(b.toString("latin1", 0, 6))) return "gif";
  return null;
}

export function saveImage(bytes: Buffer): string {
  if (bytes.length > MAX_IMAGE) throw new Error("That image is over 15 MB.");
  const ext = imageKind(bytes);
  if (!ext) throw new Error("That isn't a PNG, JPG, WebP or GIF image.");
  mkdirSync(imagesDir(), { recursive: true });
  const name = `${Date.now().toString(36)}${randomBytes(5).toString("hex")}.${ext}`;
  writeFileSync(join(imagesDir(), name), bytes, { mode: 0o600 });
  return name;
}

export function imagePath(name: string): string | null {
  if (!IMAGE_NAME.test(name)) return null;
  const p = join(imagesDir(), name);
  return existsSync(p) ? p : null;
}
