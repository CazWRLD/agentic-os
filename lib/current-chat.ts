/**
 * The chat thread the Chat page and the voice dock (Brain view text box) share.
 *
 * Whichever one last opened or started a thread records it here, so the other
 * picks up the same conversation. Browser-only; kept in localStorage.
 */
const KEY = "aos.chat.current";

export function getCurrentChat(): string | null {
  try { return localStorage.getItem(KEY); } catch { return null; }
}

export function setCurrentChat(id: string | null): void {
  try {
    if (id) localStorage.setItem(KEY, id);
    else localStorage.removeItem(KEY);
  } catch { /* storage blocked: each surface keeps its own thread */ }
}
