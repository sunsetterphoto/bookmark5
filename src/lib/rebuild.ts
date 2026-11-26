import type { BookmarksApi } from "./bookmarks-api";
import { duplicateKey } from "./dupes";
import { SETTINGS_FOLDER } from "./settings";
import { findRoots, flattenTree, rootFolders } from "./tree";
import { INBOX_TITLE, type Assignment, type BookmarkEntry } from "./types";
import { normalizeUrl } from "./url";

type Node = chrome.bookmarks.BookmarkTreeNode;

export type RebuildOp =
  | { kind: "createFolder"; key: string; title: string; parentKey: string /* "bar" or category key */ }
  | { kind: "move"; id: string; parentKey: string }
  | { kind: "remove"; id: string /* confirmed duplicate */ }
  | { kind: "removeFolder"; id: string /* only if empty at apply time */ };

export interface RebuildResult {
  applied: number;
  skipped: { op: RebuildOp; reason: string }[];
}

/** Reasons for skipped ops (any other reason is a raw browser error message). */
export const SKIP = {
  missing: "node missing",
  atTarget: "already at target",
  noTarget: "target folder missing",
  exists: "folder already exists",
  notEmpty: "not empty",
  lastCopy: "last copy",
  notBookmark: "not a bookmark",
  notFolder: "not a folder",
  root: "root folder",
} as const;

const BAR = "bar";
const INBOX_KEY = `cat:${INBOX_TITLE}`;
const catKey = (name: string, child?: string): string => (child === undefined ? `cat:${name}` : `cat:${name}/${child}`);

/** Share of moves into Eingang above which Apply needs an extra confirmation. */
export const INBOX_CONFIRM_SHARE = 0.8;

/** Moves into Eingang vs. all moves of a plan, and whether Apply needs the extra confirmation. */
export function inboxMoveStats(ops: RebuildOp[]): { inbox: number; moves: number; needsConfirm: boolean } {
  const moves = ops.filter((o): o is Extract<RebuildOp, { kind: "move" }> => o.kind === "move");
  const inbox = moves.filter((o) => o.parentKey === INBOX_KEY).length;
  return { inbox, moves: moves.length, needsConfirm: moves.length > 0 && inbox / moves.length > INBOX_CONFIRM_SHARE };
}

const childFolder = (parent: Node | undefined, title: string): Node | undefined =>
  parent?.children?.find((c) => c.url === undefined && c.title === title);

/** All bookmarks the rebuild works on: everything except the settings folder. */
export function rebuildEntries(roots: Node[]): BookmarkEntry[] {
  return flattenTree(roots).filter((e) => !e.path.includes(SETTINGS_FOLDER));
}

interface Walked {
  bookmarks: Node[];
  /** non-root folders outside the settings folder, with depth (1 = direct child of a root) */
  folders: { node: Node; depth: number }[];
  /** settings folders: never touched */
  protectedIds: string[];
  parentOf: Map<string, string>;
}

function walk(top: Node[]): Walked {
  const w: Walked = { bookmarks: [], folders: [], protectedIds: [], parentOf: new Map() };
  const visit = (n: Node, depth: number): void => {
    if (n.parentId !== undefined) w.parentOf.set(n.id, n.parentId);
    if (n.url !== undefined) {
      w.bookmarks.push(n);
      return;
    }
    if (n.title === SETTINGS_FOLDER) {
      w.protectedIds.push(n.id);
      return;
    }
    w.folders.push({ node: n, depth });
    for (const c of n.children ?? []) visit(c, depth + 1);
  };
  for (const root of top) {
    if (root.url !== undefined) continue;
    for (const c of root.children ?? []) visit(c, 1);
  }
  return w;
}

/**
 * Plans the rebuild of the real tree. Op order: createFolder → move → remove → removeFolder.
 * - creates missing category folders under the bar (reusing a bar folder / child folder with the same title),
 * - moves every bookmark (bar, other, mobile; not the settings folder) to its category; `keepInBar` → bar root,
 *   unassigned → Eingang; bookmarks already in their target are left alone,
 * - removes confirmed duplicates (never the last copy of a URL),
 * - removes old folders that will be empty, deepest first.
 */
export function buildRebuildPlan(roots: Node[], assignment: Assignment, confirmedDuplicateIds: Set<string>): RebuildOp[] {
  const ids = findRoots(roots);
  const top = rootFolders(roots);
  const bar = top.find((n) => n.id === ids.bar);

  // --- category folders
  const creates: RebuildOp[] = [];
  const known = new Set<string>([BAR]);
  const keyToId = new Map<string, string>([[BAR, ids.bar]]);
  const ensure = (key: string, title: string, parentKey: string, existing: Node | undefined): void => {
    if (known.has(key)) return;
    known.add(key);
    if (existing) keyToId.set(key, existing.id);
    else creates.push({ kind: "createFolder", key, title, parentKey });
  };
  const cats = [...assignment.categories];
  if (!cats.some((c) => c.name === INBOX_TITLE)) cats.push({ name: INBOX_TITLE, description: "" });
  for (const cat of cats) {
    const existing = childFolder(bar, cat.name);
    ensure(catKey(cat.name), cat.name, BAR, existing);
    for (const ch of cat.children ?? []) {
      ensure(catKey(cat.name, ch.name), ch.name, catKey(cat.name), existing ? childFolder(existing, ch.name) : undefined);
    }
  }
  const resolve = (path: string): string => {
    if (known.has(catKey(path))) return catKey(path);
    const head = catKey(path.split("/")[0] ?? "");
    return known.has(head) ? head : INBOX_KEY;
  };

  const w = walk(top);

  // --- confirmed duplicates; if every copy of a URL is confirmed, the oldest survives
  const groups = new Map<string, Node[]>();
  for (const b of w.bookmarks) {
    const k = duplicateKey({ url: b.url!, norm: normalizeUrl(b.url!) });
    const g = groups.get(k);
    if (g) g.push(b);
    else groups.set(k, [b]);
  }
  const removeIds = new Set<string>();
  for (const g of groups.values()) {
    const confirmed = g.filter((b) => confirmedDuplicateIds.has(b.id));
    if (confirmed.length === 0) continue;
    let survivor: Node | undefined;
    if (confirmed.length === g.length) {
      survivor = g.reduce((a, b) => ((b.dateAdded ?? 0) < (a.dateAdded ?? 0) ? b : a));
    }
    for (const b of confirmed) if (b !== survivor) removeIds.add(b.id);
  }

  // --- moves
  const keep = new Set(assignment.keepInBar ?? []);
  const moves: RebuildOp[] = [];
  const occupied = new Set<string>();
  const occupy = (id: string | undefined): void => {
    for (let cur = id; cur !== undefined && !occupied.has(cur); cur = w.parentOf.get(cur)) occupied.add(cur);
  };
  for (const b of w.bookmarks) {
    if (removeIds.has(b.id)) continue;
    const norm = normalizeUrl(b.url!);
    const item = assignment.items[norm];
    const key = keep.has(norm) ? BAR : item ? resolve(item.path) : INBOX_KEY;
    const targetId = keyToId.get(key);
    if (targetId !== undefined && targetId === b.parentId) {
      occupy(targetId);
      continue;
    }
    moves.push({ kind: "move", id: b.id, parentKey: key });
    occupy(targetId); // undefined for a folder that does not exist yet
  }

  // --- old folders that end up empty
  for (const [key, id] of keyToId) if (key !== BAR) occupy(id);
  for (const id of w.protectedIds) occupy(id);
  const removeFolders: RebuildOp[] = w.folders
    .filter((f) => !occupied.has(f.node.id))
    .sort((a, b) => b.depth - a.depth)
    .map((f) => ({ kind: "removeFolder", id: f.node.id }));

  const removes: RebuildOp[] = [...removeIds].map((id) => ({ kind: "remove", id }));
  return [...creates, ...moves, ...removes, ...removeFolders];
}

function findNode(nodes: Node[], id: string): Node | undefined {
  for (const n of nodes) {
    if (n.id === id) return n;
    const hit = n.children ? findNode(n.children, id) : undefined;
    if (hit) return hit;
  }
  return undefined;
}

function* bookmarksOf(nodes: Node[]): Generator<Node> {
  for (const n of nodes) {
    if (n.url !== undefined) yield n;
    else if (n.children) yield* bookmarksOf(n.children);
  }
}

const errorReason = (e: unknown): string => {
  const msg = e instanceof Error ? e.message : String(e);
  return /can't find|cannot find|not found/i.test(msg) ? SKIP.missing : msg;
};

/**
 * Applies the ops one by one against the current tree. Never throws for a single op: an op whose node
 * vanished, already sits at its target, or fails in the browser is reported in `skipped`, the rest continues.
 */
export async function applyRebuildPlan(
  ops: RebuildOp[],
  api: BookmarksApi,
  onProgress: (done: number, total: number) => void,
): Promise<RebuildResult> {
  const result: RebuildResult = { applied: 0, skipped: [] };
  const total = ops.length;
  onProgress(0, total);

  // Category keys of folders that already exist (first folder with the title wins, as in the plan).
  const keyToId = new Map<string, string>();
  const tree = await api.getTree();
  const ids = findRoots(tree);
  const rootIds = new Set(rootFolders(tree).map((n) => n.id));
  keyToId.set(BAR, ids.bar);
  for (const c of rootFolders(tree).find((n) => n.id === ids.bar)?.children ?? []) {
    if (c.url !== undefined) continue;
    if (!keyToId.has(catKey(c.title))) keyToId.set(catKey(c.title), c.id);
    for (const cc of c.children ?? []) {
      if (cc.url === undefined && !keyToId.has(catKey(c.title, cc.title))) keyToId.set(catKey(c.title, cc.title), cc.id);
    }
  }

  const run = async (op: RebuildOp): Promise<string | undefined> => {
    switch (op.kind) {
      case "createFolder": {
        const parentId = keyToId.get(op.parentKey);
        if (parentId === undefined) return SKIP.noTarget;
        const same = (await api.getChildren(parentId)).find((n) => n.url === undefined && n.title === op.title);
        if (same) {
          keyToId.set(op.key, same.id);
          return SKIP.exists;
        }
        keyToId.set(op.key, (await api.create({ parentId, title: op.title })).id);
        return undefined;
      }
      case "move": {
        const parentId = keyToId.get(op.parentKey);
        if (parentId === undefined) return SKIP.noTarget;
        if ((await api.getChildren(parentId)).some((n) => n.id === op.id)) return SKIP.atTarget;
        await api.move(op.id, { parentId });
        return undefined;
      }
      case "remove": {
        const now = await api.getTree();
        const node = findNode(now, op.id);
        if (!node) return SKIP.missing;
        if (node.url === undefined) return SKIP.notBookmark;
        const key = duplicateKey({ url: node.url, norm: normalizeUrl(node.url) });
        let hasCopy = false;
        for (const b of bookmarksOf(now)) {
          if (b.id !== node.id && duplicateKey({ url: b.url!, norm: normalizeUrl(b.url!) }) === key) {
            hasCopy = true;
            break;
          }
        }
        if (!hasCopy) return SKIP.lastCopy;
        await api.remove(op.id);
        return undefined;
      }
      case "removeFolder": {
        const node = findNode(await api.getTree(), op.id);
        if (!node) return SKIP.missing;
        if (rootIds.has(node.id) || node.parentId === undefined || node.id === "0") return SKIP.root;
        if (node.url !== undefined) return SKIP.notFolder;
        if ((node.children ?? []).length > 0) return SKIP.notEmpty;
        await api.remove(op.id);
        return undefined;
      }
    }
  };

  let done = 0;
  for (const op of ops) {
    let reason: string | undefined;
    try {
      reason = await run(op);
    } catch (e) {
      reason = errorReason(e);
    }
    if (reason === undefined) result.applied++;
    else result.skipped.push({ op, reason });
    onProgress(++done, total);
  }
  return result;
}
