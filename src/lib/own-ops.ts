import type { BookmarksApi } from "./bookmarks-api";

/**
 * Ids of bookmarks Bookmark5 itself moved recently, so its own moves never trigger an auto-sort.
 * One chrome.storage.session key per id (`b5.ownOp:<id>` = timestampMs), shared by the service worker and
 * the New Tab page; no read-modify-write across contexts.
 */
export const OWN_OP_PREFIX = "b5.ownOp:";
export const ownOpKey = (id: string): string => OWN_OP_PREFIX + id;
/** Entries older than this are ignored and pruned when read. */
export const OWN_OPS_TTL_MS = 60_000;

export interface SessionStore {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

const session = (): SessionStore => chrome.storage.session;

/** Records ids as moved by Bookmark5 (call before the bookmarks API call). */
export function recordOwnOps(ids: string[], now: number = Date.now(), storage: SessionStore = session()): Promise<void> {
  return storage.set(Object.fromEntries(ids.map((id) => [ownOpKey(id), now])));
}

/** True if Bookmark5 moved this id in the last 60 s. An expired entry is removed. */
export async function isOwnOp(id: string, now: number = Date.now(), storage: SessionStore = session()): Promise<boolean> {
  const key = ownOpKey(id);
  const ts = (await storage.get(key))[key];
  if (typeof ts === "number" && now - ts < OWN_OPS_TTL_MS) return true;
  if (ts !== undefined) await storage.remove(key);
  return false;
}

/** BookmarksApi whose moves are recorded as own operations first (used by the rebuild). */
export function withOwnOps(api: BookmarksApi, record: (ids: string[]) => Promise<void> = (ids) => recordOwnOps(ids)): BookmarksApi {
  return {
    ...api,
    move: async (id, d) => {
      await record([id]);
      return api.move(id, d);
    },
  };
}
