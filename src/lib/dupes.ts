import type { BookmarkEntry } from "./types";

type Group = { norm: string; keep: BookmarkEntry; remove: BookmarkEntry[] };

const isHttp = (url: string): boolean => /^https?:/i.test(url);

/** Grouping key: normalized URL for http(s), exact raw string for everything else. */
export const duplicateKey = (e: { url: string; norm: string }): string => (isHttp(e.url) ? e.norm : e.url);
const keyOf = duplicateKey;

/** Folder path of an entry without its root folder title, e.g. "Eigene Projekte/Website". */
const folderOf = (e: BookmarkEntry): string => e.path.slice(1).join("/");

/**
 * Groups bookmarks with the same normalized URL. `keep` is the entry that already sits in the bar
 * folder given by `targetOf(entry)` (oldest of those), otherwise the oldest entry overall.
 */
export function findDuplicates(entries: BookmarkEntry[], targetOf?: (e: BookmarkEntry) => string | undefined): Group[] {
  const byKey = new Map<string, BookmarkEntry[]>();
  for (const e of entries) {
    const k = keyOf(e);
    const list = byKey.get(k);
    if (list) list.push(e);
    else byKey.set(k, [e]);
  }
  const oldestFirst = (a: BookmarkEntry, b: BookmarkEntry): number => a.dateAdded - b.dateAdded;
  const groups: Group[] = [];
  for (const [norm, list] of byKey) {
    if (list.length < 2) continue;
    const sorted = [...list].sort(oldestFirst);
    const target = targetOf?.(sorted[0]!);
    // Targets are bar paths ("" = bar root); a same-named folder under Other/Mobile is not the target.
    const inTarget = target !== undefined ? sorted.filter((e) => e.rootKind === "bar" && folderOf(e) === target) : [];
    const keep = inTarget[0] ?? sorted[0]!;
    groups.push({ norm, keep, remove: sorted.filter((e) => e !== keep) });
  }
  return groups;
}
