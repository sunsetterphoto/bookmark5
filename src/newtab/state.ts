import type { FavoriteOp } from "../lib/favorites";
import { SETTINGS_FOLDER, type Settings } from "../lib/settings";
import { flattenTree } from "../lib/tree";
import { INBOX_TITLE, type BookmarkEntry } from "../lib/types";

/** "barRoot": only the bookmarks directly in the bookmarks bar (links kept in the bar). */
export type View =
  | { kind: "category"; folderId: string }
  | { kind: "favorites" | "frequent" | "recent" | "all" | "inbox" | "barRoot" };

export type Row = BookmarkEntry & {
  clicks: number;
  lastVisit: number;
  /** originalAdded ?? dateAdded */
  added: number;
  category: string;
  domain: string;
  /** path.join(" / "), column labelled "Path" */
  oldPath: string;
  /** all ancestor folder ids, nearest first, up to and including the root folder */
  folderIds: string[];
  /** its norm is in the synced favorites */
  favorite: boolean;
};

export type SortKey = "title" | "domain" | "category" | "added" | "clicks" | "lastVisit" | "oldPath";
export type SortDir = "asc" | "desc";

const LIMIT = 50;

function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function buildRows(
  roots: chrome.bookmarks.BookmarkTreeNode[],
  clicks: Map<string, { count: number; lastVisit: number }>,
  meta: Map<string, number>,
  favorites: ReadonlySet<string> = new Set(),
): Row[] {
  // Parent of every folder; the invisible root "0" is not a folder the user can see.
  const parentOf = new Map<string, string>();
  const walk = (n: chrome.bookmarks.BookmarkTreeNode): void => {
    if (n.url !== undefined) return;
    for (const c of n.children ?? []) {
      if (c.url === undefined && n.id !== "0") parentOf.set(c.id, n.id);
      walk(c);
    }
  };
  roots.forEach(walk);

  // The settings bookmark (folder .bookmark5) is internal: never listed, counted, moved or deleted here.
  return flattenTree(roots)
    .filter((e) => !e.path.includes(SETTINGS_FOLDER))
    .map((e) => {
      const folderIds: string[] = [];
      for (let id: string | undefined = e.parentId; id && id !== "0"; id = parentOf.get(id)) folderIds.push(id);
      const c = clicks.get(e.norm);
      return {
        ...e,
        clicks: c?.count ?? 0,
        lastVisit: c?.lastVisit ?? 0,
        added: meta.get(e.norm) ?? e.dateAdded,
        category: e.rootKind === "bar" ? (e.path[1] ?? "") : "",
        domain: domainOf(e.url),
        oldPath: e.path.join(" / "),
        folderIds,
        favorite: favorites.has(e.norm),
      };
    });
}

function matches(r: Row, terms: string[]): boolean {
  if (terms.length === 0) return true;
  const hay = `${r.title}\n${r.url}\n${r.domain}`.toLowerCase();
  return terms.every((t) => hay.includes(t));
}

export function selectRows(entries: Row[], view: View, query: string): Row[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = entries.filter((r) => matches(r, terms));
  switch (view.kind) {
    case "all":
      return found;
    case "favorites":
      return found.filter((r) => r.favorite);
    case "category":
      return found.filter((r) => r.folderIds.includes(view.folderId));
    case "inbox":
      return found.filter((r) => r.rootKind === "bar" && r.category === INBOX_TITLE);
    case "barRoot":
      return found.filter((r) => r.rootKind === "bar" && r.path.length === 1);
    case "frequent":
      return sortRows(
        found.filter((r) => r.clicks > 0),
        "clicks",
        "desc",
      ).slice(0, LIMIT);
    case "recent":
      return sortRows(found, "added", "desc").slice(0, LIMIT);
  }
}

const collator = new Intl.Collator("de");

export function sortRows(rows: Row[], key: SortKey, dir: SortDir): Row[] {
  const sign = dir === "asc" ? 1 : -1;
  const cmp =
    key === "added" || key === "clicks" || key === "lastVisit"
      ? (a: Row, b: Row) => (a[key] - b[key]) * sign
      : (a: Row, b: Row) => collator.compare(a[key], b[key]) * sign;
  return [...rows].sort(cmp);
}

export const SORT_KEYS: readonly SortKey[] = ["title", "domain", "category", "added", "clicks", "lastVisit", "oldPath"];

/**
 * Ids from a drag payload, or [] if it is not a JSON array of strings.
 * Only ids that belong to known bookmarks are kept.
 */
export function parseDropPayload(raw: string, known: { has(id: string): boolean }): string[] {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data) || !data.every((x): x is string => typeof x === "string")) return [];
  return data.filter((id) => known.has(id));
}

/** The selected ids that are currently visible, in display order; hidden rows are never acted on. */
export function effectiveSelection(selected: ReadonlySet<string>, visible: Row[]): string[] {
  return visible.filter((r) => selected.has(r.id)).map((r) => r.id);
}

/** A view read from storage, or null if its shape is not a known view. */
export function validateView(v: unknown): View | null {
  if (typeof v !== "object" || v === null) return null;
  const kind = (v as { kind?: unknown }).kind;
  if (kind === "favorites" || kind === "frequent" || kind === "recent" || kind === "all" || kind === "inbox" || kind === "barRoot") return { kind };
  const folderId = (v as { folderId?: unknown }).folderId;
  if (kind === "category" && typeof folderId === "string" && folderId !== "") return { kind, folderId };
  return null;
}

/** A sort setting read from storage, or null if invalid. */
export function validateSort(v: unknown): { key: SortKey; dir: SortDir } | null {
  if (typeof v !== "object" || v === null) return null;
  const { key, dir } = v as { key?: unknown; dir?: unknown };
  if (!SORT_KEYS.includes(key as SortKey) || (dir !== "asc" && dir !== "desc")) return null;
  return { key: key as SortKey, dir };
}

/** How the center pane shows a view (Explorer-like). */
export type Layout = "details" | "list" | "icons" | "cards";
export const LAYOUTS: readonly Layout[] = ["details", "list", "icons", "cards"];

/** Key of a view in the per-device layout map: "category:<id>" or the view kind. */
export function layoutKey(view: View): string {
  return view.kind === "category" ? `category:${view.folderId}` : view.kind;
}

/** all → details, favorites → icons, everything else → list. */
export function defaultLayout(view: View): Layout {
  const key = layoutKey(view);
  return key === "all" ? "details" : key === "favorites" ? "icons" : "list";
}

/** The stored layout map with every invalid entry dropped. */
export function validateLayouts(v: unknown): Record<string, Layout> {
  const out: Record<string, Layout> = {};
  if (typeof v !== "object" || v === null || Array.isArray(v)) return out;
  for (const [k, l] of Object.entries(v as Record<string, unknown>)) {
    if (LAYOUTS.includes(l as Layout)) out[k] = l as Layout;
  }
  return out;
}

/** Rows with `favorite` set from `favorites`; rows whose flag does not change are returned as they are. */
export function markFavorites(rows: Row[], favorites: ReadonlySet<string>): Row[] {
  return rows.map((r) => {
    const on = favorites.has(r.norm);
    return r.favorite === on ? r : { ...r, favorite: on };
  });
}

/** What a new tab shows first (per device); "last" = the view used last. */
export type StartView = "favorites" | "frequent" | "recent" | "all" | "last";
export const START_VIEWS: readonly StartView[] = ["favorites", "frequent", "recent", "all", "last"];

/** A start view read from storage; "last" for anything unknown. */
export function validateStartView(v: unknown): StartView {
  return START_VIEWS.includes(v as StartView) ? (v as StartView) : "last";
}

/** last → the stored view (or Frequent); otherwise that view. */
export function initialView(start: StartView, stored: View | null): View {
  return start === "last" ? (stored ?? { kind: "frequent" }) : { kind: start };
}

/**
 * First run: the rebuild assistant opens by itself while the settings have no categories (a missing
 * settings bookmark counts as none; a star can create one with defaults) and it was never closed here.
 */
export function shouldAutoOpenWizard(settings: Settings | undefined, dismissed: boolean): boolean {
  return !dismissed && (!settings || settings.categories.length === 0);
}

export interface FavoriteWriter {
  /** Queues one star click and (re)starts the debounce timer. */
  toggle(op: FavoriteOp): void;
  /** Starts a write of everything queued now, unless one is already running. */
  flush(): void;
  /** Writes ops left over from a failed write; nothing while a write runs or a click's timer is pending. */
  retry(): void;
  /** Takes every op not yet confirmed (running write included) out of the writer, e.g. to hand them on. */
  drain(): FavoriteOp[];
  /** Puts drained ops back in front of the queue (handing them on failed); they wait for the next click/retry. */
  restore(ops: readonly FavoriteOp[]): void;
  /** Ops not yet confirmed as written: the running write's first, then the queued ones. */
  pending(): FavoriteOp[];
  /** Number of completed writes; a settings read started before a write finished is stale. */
  writes(): number;
  dispose(): void;
}

/**
 * Debounced, serialized writer of favorite ops. All ops queued since the last write go into one write;
 * never two writes at once (ops clicked meanwhile wait and follow it). A failed write keeps its ops queued;
 * they are retried with the next click, not in a loop. `onSaved` gets the stored list and the ops still pending.
 */
export function createFavoriteWriter(
  write: (ops: FavoriteOp[]) => Promise<string[]>,
  onSaved: (stored: string[], pending: FavoriteOp[]) => void,
  delay = 400,
): FavoriteWriter {
  let queued: FavoriteOp[] = [];
  let inflight: FavoriteOp[] | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let done = 0;
  let disposed = false;
  /** bumped by drain(): the result of a write that was running then is ignored */
  let epoch = 0;

  const schedule = (): void => {
    clearTimeout(timer);
    timer = setTimeout(flush, delay);
  };

  function flush(): void {
    clearTimeout(timer);
    timer = undefined;
    if (disposed || inflight || queued.length === 0) return;
    const ops = queued;
    inflight = ops;
    queued = [];
    const mine = epoch;
    write(ops).then(
      (stored) => {
        if (mine !== epoch) return;
        inflight = null;
        done++;
        onSaved(stored, [...queued]);
        if (queued.length > 0) schedule();
      },
      (e: unknown) => {
        if (mine !== epoch) return;
        console.warn("Bookmark5: saving favorites failed, will retry", e);
        const clickedMeanwhile = queued.length > 0;
        queued = [...ops, ...queued];
        inflight = null;
        if (clickedMeanwhile) schedule();
      },
    );
  }

  return {
    toggle(op) {
      queued.push(op);
      schedule();
    },
    flush,
    retry() {
      if (!inflight && timer === undefined) flush();
    },
    drain() {
      const ops = [...(inflight ?? []), ...queued];
      epoch++;
      inflight = null;
      queued = [];
      clearTimeout(timer);
      timer = undefined;
      return ops;
    },
    restore(ops) {
      queued = [...ops, ...queued];
    },
    pending: () => [...(inflight ?? []), ...queued],
    writes: () => done,
    dispose() {
      disposed = true;
      clearTimeout(timer);
    },
  };
}

export type GridKey = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown";

/**
 * Next focus index in a grid of `count` items laid out in `columns` columns (list and details: 1).
 * Left/right step by one and wrap across rows; up/down step by a row and stay put when there is no
 * row above/below (like a file manager); down into a shorter last row lands on its last item.
 * index < 0 = nothing focused.
 */
export function gridMove(index: number, key: GridKey, columns: number, count: number): number {
  if (count <= 0) return -1;
  const last = count - 1;
  const forward = key === "ArrowRight" || key === "ArrowDown";
  if (index < 0 || index > last) return forward ? 0 : last;
  const cols = Math.max(1, Math.floor(columns) || 1);
  switch (key) {
    case "ArrowLeft":
      return Math.max(0, index - 1);
    case "ArrowRight":
      return Math.min(last, index + 1);
    case "ArrowUp":
      return index - cols < 0 ? index : index - cols;
    case "ArrowDown":
      return Math.floor(index / cols) === Math.floor(last / cols) ? index : Math.min(last, index + cols);
  }
}
