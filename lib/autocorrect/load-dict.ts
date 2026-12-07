/**
 * The autocorrect word list, fetched and indexed once per page and shared by
 * everything that checks text (live autocorrect, the composer's underlines).
 */

import { buildDict, type Dict } from "./engine";

let pending: Promise<Dict> | null = null;

export function loadDict(): Promise<Dict> {
  if (!pending) {
    pending = fetch("/autocorrect/words-en.txt")
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then(buildDict)
      .catch((e) => { pending = null; throw e; });
  }
  return pending;
}
