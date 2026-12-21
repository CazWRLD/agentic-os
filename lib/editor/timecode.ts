/** SMPTE timecode <-> frames. Non-drop for every rate; drop-frame for 29.97 and 59.94. */
import type { Rate } from "./model";

const nominal = (r: Rate) => Math.round(r.num / r.den);
export const isDropRate = (r: Rate) => r.den === 1001 && (nominal(r) === 30 || nominal(r) === 60);
const pad = (n: number, w = 2) => String(Math.trunc(n)).padStart(w, "0");

export function framesToTC(frames: number, rate: Rate, dropFrame = isDropRate(rate)): string {
  const neg = frames < 0;
  let f = Math.abs(Math.round(frames));
  const fps = nominal(rate);
  const drop = dropFrame && isDropRate(rate);
  if (drop) {
    const d = fps === 30 ? 2 : 4;
    const perMin = fps * 60 - d;
    const per10 = fps * 600 - d * 9;
    const tens = Math.floor(f / per10);
    const rem = f % per10;
    f += d * 9 * tens + (rem > d ? d * Math.floor((rem - d) / perMin) : 0);
  }
  const ff = f % fps;
  const s = Math.floor(f / fps);
  const tc = `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}${drop ? ";" : ":"}${pad(ff)}`;
  return neg ? `-${tc}` : tc;
}

/** Parse "HH:MM:SS:FF", "HH:MM:SS;FF", "MM:SS:FF", "SS:FF" or a bare frame count. */
export function tcToFrames(tc: string, rate: Rate): number | null {
  const s = tc.trim();
  if (/^-?\d+$/.test(s)) return parseInt(s, 10);
  const m = s.match(/^(-)?(?:(\d+)[:;.])?(?:(\d+)[:;.])?(\d+)[:;.](\d+)$/);
  if (!m) return null;
  const fps = nominal(rate);
  const parts = [m[2], m[3], m[4], m[5]].filter((x) => x !== undefined).map(Number);
  while (parts.length < 4) parts.unshift(0);
  const [hh, mm, ss, ff] = parts;
  if (ff >= fps || ss >= 60 || mm >= 60) return null;
  let total = ((hh * 60 + mm) * 60 + ss) * fps + ff;
  if (s.includes(";") && isDropRate(rate)) {
    const d = fps === 30 ? 2 : 4;
    const mins = hh * 60 + mm;
    total -= d * (mins - Math.floor(mins / 10));
  }
  return m[1] ? -total : total;
}
