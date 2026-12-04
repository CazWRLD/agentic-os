/**
 * Edited messages and their versions, Claude-style.
 *
 * Editing a message you sent keeps what was there: the old text and every
 * turn that followed it become an earlier version of that message, and the
 * chat carries on from the edited text. The message then shows "< 2/2 >" and
 * flipping back brings that version's replies back with it.
 *
 * Storage: the user turn holds every version (`versions`) and which one is on
 * screen (`version`). The version on screen keeps its replies in the thread's
 * own `turns` after the message (its `tail` here stays empty); the others keep
 * theirs in `tail`. A tail can hold edited messages of its own, so versions nest.
 *
 * Pure functions on a turn list (no file access), so the Chat page and the
 * server apply exactly the same change.
 */

import type { ChatTurn } from "./chats";

export type UserTurn = Extract<ChatTurn, { role: "user" }>;

/** One version of a message you sent: its text and the turns that followed it. */
export type MessageVersion = { content: string; at: number; tail: ChatTurn[] };

/** How many versions one message keeps before the oldest drop off. */
export const MAX_VERSIONS = 20;

function userAt(turns: ChatTurn[], index: number): UserTurn | null {
  const t = turns[index];
  return t && t.role === "user" ? t : null;
}

/** Which version is on screen, and how many there are (1 of 1 for a message never edited). */
export function versionOf(turn: UserTurn): { index: number; count: number } {
  const count = turn.versions?.length ?? 1;
  return { index: Math.min(Math.max(turn.version ?? count - 1, 0), count - 1), count };
}

/** Every version of the message, with the one on screen holding the turns after it now. */
function snapshot(turns: ChatTurn[], index: number, u: UserTurn): MessageVersion[] {
  const { index: cur } = versionOf(u);
  const list: MessageVersion[] = u.versions?.length ? u.versions.map((v) => ({ ...v })) : [{ content: u.content, at: u.at, tail: [] }];
  list[cur] = { content: u.content, at: u.at, tail: turns.slice(index + 1) };
  return list;
}

/**
 * Edit the message at `index`: its text becomes `content`, the turns after it
 * move into the version that was on screen, and the chat ends at the edited
 * message (the caller adds the new reply). Returns null if `index` isn't a message you sent.
 */
export function editMessage(turns: ChatTurn[], index: number, content: string, now = Date.now()): ChatTurn[] | null {
  const u = userAt(turns, index);
  if (!u) return null;
  let versions = [...snapshot(turns, index, u), { content, at: now, tail: [] }];
  if (versions.length > MAX_VERSIONS) versions = versions.slice(-MAX_VERSIONS);
  const edited: UserTurn = { role: "user", content, at: now, versions, version: versions.length - 1 };
  return [...turns.slice(0, index), edited];
}

/**
 * Show another version of the message at `index`: the turns after it are put
 * away with the version on screen, and version `to` comes back with its own.
 * Returns null if there's no such message or version.
 */
export function showVersion(turns: ChatTurn[], index: number, to: number): ChatTurn[] | null {
  const u = userAt(turns, index);
  if (!u?.versions?.length || to < 0 || to >= u.versions.length) return null;
  if (to === versionOf(u).index) return turns;
  const versions = snapshot(turns, index, u);
  const pick = versions[to];
  versions[to] = { ...pick, tail: [] };
  const shown: UserTurn = { role: "user", content: pick.content, at: pick.at, versions, version: to };
  return [...turns.slice(0, index), shown, ...pick.tail];
}
