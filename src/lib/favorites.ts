import type { BookmarksApi } from "./bookmarks-api";
import { withLock } from "./locks";
import {
  encodeFavorites,
  FAVORITES_TITLE,
  SETTINGS_FOLDER,
  scanSettings,
  validFavoritesBookmarks,
} from "./settings";

type Node = chrome.bookmarks.BookmarkTreeNode;

/** One star/unstar click: `on` = should be a favorite afterwards. */
export type FavoriteOp = { norm: string; on: boolean };

export { FAVORITES_TITLE, decodeFavorites, encodeFavorites } from "./settings";
export const FAVORITES_LOCK = "b5-favorites";
/** Most ops one message from a closing New Tab page may carry (after dedupe: one per norm). */
export const MAX_FAVORITE_OPS = 10000;

/** Applies ops in order (the later op for a norm wins); keeps existing order, appends new norms, no duplicates. */
export function applyFavoriteOps(current: readonly string[], ops: readonly FavoriteOp[]): string[] {
  const set = new Set(current);
  for (const op of ops) {
    if (op.on) set.add(op.norm);
    else set.delete(op.norm);
  }
  return [...set];
}

/** One op per norm, the last one wins (same result as applying all of them in order). */
export function dedupeFavoriteOps(ops: readonly FavoriteOp[]): FavoriteOp[] {
  const last = new Map<string, boolean>();
  for (const op of ops) {
    last.delete(op.norm);
    last.set(op.norm, op.on);
  }
  return [...last].map(([norm, on]) => ({ norm, on }));
}

interface FavoritesScan {
  otherId: string;
  folders: Node[];
  /** favorites bookmarks whose value decodes; undecodable ones are never read nor written */
  valid: Node[];
  /** folder for a new favorites bookmark: beside an undecodable one, else the first `.bookmark5` folder */
  folderForNew: string | undefined;
  /** union of the valid candidates; while none exists, `settings.favorites` (one-time migration) */
  favorites: string[];
}

/** Strict: rejects when the bookmarks API fails. */
async function scanFavorites(api: BookmarksApi): Promise<FavoritesScan> {
  const { otherId, folders, chosen } = await scanSettings(api);
  const valid = validFavoritesBookmarks(folders);
  const anyCandidate = folders.find((f) => (f.children ?? []).some((n) => n.url !== undefined && n.title === FAVORITES_TITLE));
  // A decodable favorites bookmark wins over the old settings field, so an unstar of a migrated favorite
  // sticks (updateSettings drops that field once a favorites bookmark exists).
  const lists = valid.length > 0 ? valid.map((v) => v.favorites) : [chosen?.settings?.favorites ?? []];
  return {
    otherId,
    folders,
    valid: valid.map((v) => v.node),
    folderForNew: (anyCandidate ?? folders[0])?.id,
    favorites: [...new Set(lists.flat())],
  };
}

/** Current favorites (norms). Rejects on a bookmarks API error. */
export async function readFavorites(api: BookmarksApi): Promise<string[]> {
  return (await scanFavorites(api)).favorites;
}

/**
 * Read-modify-write of the favorites under the "b5-favorites" lock: applies `ops` to the union of all
 * decodable favorites bookmarks and writes the result into every one of them (duplicates converge, an unstar
 * sticks). Undecodable ones (corrupt, other version) are left byte-identical; if none decodes, a new one is
 * created beside them (and the `.bookmark5` folder if missing). Never deletes a candidate, never writes the
 * settings bookmark, never prunes stale norms. Rejects on an API error before writing anything.
 */
export function updateFavorites(api: BookmarksApi, ops: readonly FavoriteOp[], now: number = Date.now()): Promise<string[]> {
  return withLock(FAVORITES_LOCK, async () => {
    const { otherId, valid, folderForNew, favorites: current } = await scanFavorites(api);
    const favorites = applyFavoriteOps(current, ops);
    const url = encodeFavorites(favorites, now);
    if (valid.length === 0) {
      const folderId = folderForNew ?? (await api.create({ parentId: otherId, title: SETTINGS_FOLDER })).id;
      await api.create({ parentId: folderId, title: FAVORITES_TITLE, url });
    } else {
      for (const c of valid) await api.update(c.id, { url });
    }
    return favorites;
  });
}

/** Ops from a "b5-fav-ops" message, or null if the message has any other shape (or too many ops). */
export function parseFavoriteOpsMessage(msg: unknown): FavoriteOp[] | null {
  if (typeof msg !== "object" || msg === null) return null;
  const { type, ops } = msg as { type?: unknown; ops?: unknown };
  if (type !== "b5-fav-ops" || !Array.isArray(ops) || ops.length === 0 || ops.length > MAX_FAVORITE_OPS) return null;
  const out: FavoriteOp[] = [];
  for (const op of ops) {
    if (typeof op !== "object" || op === null) return null;
    const { norm, on } = op as { norm?: unknown; on?: unknown };
    if (typeof norm !== "string" || norm === "" || typeof on !== "boolean") return null;
    out.push({ norm, on });
  }
  return out;
}
