import { recordOwnOps } from "../lib/own-ops";

export function faviconUrl(pageUrl: string, size: 16 | 32 | 64 = 16): string {
  return chrome.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(pageUrl)}&size=${size}`);
}

/** Opens in this tab or a background tab. chrome.tabs.update/create work without the "tabs" permission. */
export function openUrl(url: string, newTab: boolean): void {
  const p = newTab ? chrome.tabs.create({ url, active: false }) : chrome.tabs.update({ url });
  p.catch((e: unknown) => console.warn("Bookmark5: cannot open", url, e));
}

export const DRAG_MIME = "application/x-bookmark5-ids";

/** Moves bookmarks; records them as Bookmark5's own moves first, so they never trigger an auto-sort. */
export async function moveBookmarks(ids: string[], parentId: string): Promise<void> {
  try {
    await recordOwnOps(ids);
  } catch (e) {
    console.warn("Bookmark5: recording own moves failed", e);
  }
  for (const id of ids) {
    // A node may have vanished meanwhile (Sync, another window); skip it and continue.
    try {
      await chrome.bookmarks.move(id, { parentId });
    } catch (e) {
      console.warn("Bookmark5: move failed", id, e);
    }
  }
}

export async function removeBookmarks(ids: string[]): Promise<void> {
  for (const id of ids) {
    try {
      await chrome.bookmarks.remove(id);
    } catch (e) {
      console.warn("Bookmark5: remove failed", id, e);
    }
  }
}

export function readStored<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export function writeStored(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable: layout just is not remembered */
  }
}
