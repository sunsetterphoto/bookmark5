import type { BookmarksApi } from "./bookmarks-api";
import { buildClassifierContext, classify, type ClassifierContext, type ClassifyResult, type LabeledExample } from "./classify/combine";
import { hostOf } from "./classify/rules";
import { bookmarkText, categoryText } from "./classify/text";
import type { KeyValueStorage } from "./clicks";
import { fnv1a } from "./embed-client";
import { isLocked, SETTINGS_FOLDER, type Settings } from "./settings";
import { categoryFolders, findRoots, flattenTree, rootFolders } from "./tree";
import { INBOX_TITLE, type BookmarkEntry } from "./types";
import { normalizeUrl } from "./url";

type Node = chrome.bookmarks.BookmarkTreeNode;
export type Roots = { bar: string; other: string; mobile: string };

/** The category names classification may use as labels and targets: settings.categories minus Eingang. */
export function categoryNames(settings: Settings): Set<string> {
  return new Set(settings.categories.map((c) => c.name).filter((n) => n !== INBOX_TITLE));
}

/** Random wait before sorting: 5 s + up to 20 s, so devices rarely act at once and the SW stays below its ~30 s idle limit. */
export const AUTOSORT_MIN_DELAY_MS = 5_000;
export const AUTOSORT_DELAY_SPREAD_MS = 20_000;

export const SUGGESTIONS_PREFIX = "suggestions:";
/** chrome.storage.local key of the top-3 suggestions for a bookmark in Eingang. */
export const suggestionKey = (norm: string): string => SUGGESTIONS_PREFIX + norm;
export type Suggestion = { category: string; score: number };

/** The 3 best categories (Eingang left out) as one-click suggestions. */
export function topSuggestions(ranked: ClassifyResult["ranked"]): Suggestion[] {
  return ranked
    .filter((r) => r.category !== INBOX_TITLE)
    .slice(0, 3)
    .map((r) => ({ category: r.category, score: r.score }));
}

/** Stored suggestions, or undefined if missing or malformed. */
export function parseSuggestions(v: unknown): Suggestion[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: Suggestion[] = [];
  for (const x of v) {
    if (typeof x !== "object" || x === null) return undefined;
    const { category, score } = x as Record<string, unknown>;
    if (typeof category !== "string" || typeof score !== "number") return undefined;
    out.push({ category, score });
  }
  return out;
}

export type AutosortOutcome = "moved" | "inbox" | "skipped";

/**
 * True only for a bookmark (has url) directly in the bar, "other" or "mobile" root (so never in a category,
 * Eingang or `.bookmark5`), whose link is not kept in the bar and that Bookmark5 did not move itself in the
 * last 60 s. A bookmark the user filed into a category is therefore never auto-moved.
 */
export function isAutosortCandidate(
  node: { id: string; parentId: string; url?: string },
  roots: Roots,
  categoryIds: Set<string>,
  ownOps: Set<string>,
  keepInBar: Set<string> = new Set(),
): boolean {
  if (node.url === undefined) return false;
  if (node.parentId !== roots.bar && node.parentId !== roots.other && node.parentId !== roots.mobile) return false;
  if (categoryIds.has(node.parentId) || ownOps.has(node.id)) return false;
  return !keepInBar.has(normalizeUrl(node.url));
}

export function findNode(nodes: Node[], id: string): Node | undefined {
  for (const n of nodes) {
    if (n.id === id) return n;
    const hit = n.children ? findNode(n.children, id) : undefined;
    if (hit) return hit;
  }
  return undefined;
}

export interface AutosortDeps {
  random: () => number;
  now: () => number;
  api: BookmarksApi;
  classify: (id: string) => Promise<ClassifyResult>;
  /** shared settings; should throw if the bookmarks API fails */
  settings: () => Promise<Settings>;
  /** chrome.storage.local (suggestions) */
  storage: KeyValueStorage;
  /** records the id as Bookmark5's own move (before moving it) */
  recordOwnOp: (id: string) => Promise<void>;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// One shared chain, so concurrent auto-sorts never create two Eingang folders.
let inboxChain: Promise<unknown> = Promise.resolve();

/** Bar child folder titled Eingang; created if missing. Serialized within this context (the SW). */
function inboxFolder(api: BookmarksApi, barId: string): Promise<string> {
  const run = inboxChain.then(async () => {
    const found = (await api.getChildren(barId)).find((n) => n.url === undefined && n.title === INBOX_TITLE);
    return found?.id ?? (await api.create({ parentId: barId, title: INBOX_TITLE })).id;
  });
  inboxChain = run.catch(() => {});
  return run;
}

/**
 * Waits 5–25 s, then re-reads the bookmark. Skips if it is gone, its parent changed (another device or the
 * user moved it), its link is now kept in the bar, autosort is off (no categories) or a rebuild lock is held.
 * Confidence ≥ autoThreshold → moved into the top-level category folder; otherwise into Eingang, with the
 * top-3 suggestions stored under `suggestions:<norm>`.
 */
export async function scheduleAutosort(id: string, deps: AutosortDeps): Promise<AutosortOutcome> {
  const { api } = deps;
  const before = findNode(await api.getTree(), id);
  if (!before || before.url === undefined) return "skipped";
  const origin = before.parentId;

  await sleep(AUTOSORT_MIN_DELAY_MS + deps.random() * AUTOSORT_DELAY_SPREAD_MS);

  const node = findNode(await api.getTree(), id);
  if (node?.url === undefined || node.parentId !== origin) return "skipped";
  const settings = await deps.settings();
  if (settings.categories.length === 0 || isLocked(settings, deps.now())) return "skipped";
  const norm = normalizeUrl(node.url);
  if (settings.keepInBar.includes(norm)) return "skipped";

  const result = await deps.classify(id);

  // classification may take a while (embedding): check again right before moving
  const tree = await api.getTree();
  const now = findNode(tree, id);
  if (!now || now.url === undefined || now.parentId !== origin) return "skipped";
  const barId = findRoots(tree).bar;
  const top = result.ranked[0];
  const target =
    top && categoryNames(settings).has(top.category) && result.confidence >= settings.autoThreshold
      ? categoryFolders(tree).find((c) => c.title === top.category)?.id
      : undefined;
  if (target !== undefined) {
    await deps.recordOwnOp(id);
    await api.move(id, { parentId: target });
    return "moved";
  }
  const inboxId = await inboxFolder(api, barId);
  await deps.recordOwnOp(id);
  await api.move(id, { parentId: inboxId });
  await deps.storage.set({ [suggestionKey(norm)]: topSuggestions(result.ranked) });
  return "inbox";
}

export interface ConsiderDeps extends AutosortDeps {
  isOwnOp: (id: string) => Promise<boolean>;
  /** root folder ids (cached by the caller; they never change) */
  roots: () => Promise<Roots>;
}

/**
 * Entry point for bookmarks.onCreated (only: a move is a deliberate user action): schedules an auto-sort
 * if autosort is active (settings with ≥ 1 category) and the bookmark is a candidate. `node` is the event's
 * node, used for a cheap pre-filter (folders, parents that are not a root). `pending` holds ids already
 * waiting, so the same bookmark is never scheduled twice. "ignored" = not scheduled.
 */
export async function considerForAutosort(
  id: string,
  deps: ConsiderDeps,
  pending: Set<string> = new Set(),
  node?: { parentId?: string; url?: string },
): Promise<AutosortOutcome | "ignored"> {
  if (pending.has(id)) return "ignored";
  if (node) {
    if (node.url === undefined) return "ignored";
    const r = await deps.roots();
    if (node.parentId !== r.bar && node.parentId !== r.other && node.parentId !== r.mobile) return "ignored";
  }
  if (pending.has(id)) return "ignored"; // again: another call may have started while roots were read
  pending.add(id);
  try {
    if (await deps.isOwnOp(id)) return "ignored";
    const tree = await deps.api.getTree();
    const cur = findNode(tree, id);
    if (!cur || cur.parentId === undefined) return "ignored";
    const settings = await deps.settings();
    if (settings.categories.length === 0) return "ignored";
    const categoryIds = new Set(categoryFolders(tree).map((c) => c.id));
    const candidate = isAutosortCandidate(
      { id: cur.id, parentId: cur.parentId, ...(cur.url !== undefined ? { url: cur.url } : {}) },
      findRoots(tree),
      categoryIds,
      new Set(),
      new Set(settings.keepInBar),
    );
    if (!candidate) return "ignored";
    return await scheduleAutosort(id, deps);
  } finally {
    pending.delete(id);
  }
}

// ---------- classifier context at runtime

export interface LabeledEntry {
  entry: BookmarkEntry;
  /** top-level category folder title */
  category: string;
}

/**
 * Bookmarks inside the bar's category folders (any depth), labeled with the top-level folder title. Only
 * folders named like a category in `names` count (other bar folders such as "Imported" are no labels);
 * Eingang and `.bookmark5` never.
 */
export function labeledEntries(tree: Node[], names: Set<string>): LabeledEntry[] {
  return flattenTree(tree).flatMap((e) => {
    const category = e.path[1];
    if (e.rootKind !== "bar" || category === undefined || category === INBOX_TITLE || e.path.includes(SETTINGS_FOLDER)) {
      return [];
    }
    return names.has(category) ? [{ entry: e, category }] : [];
  });
}

/** Norms of the bookmarks inside the bar's Eingang folder (any depth). */
function inboxNorms(tree: Node[]): Set<string> {
  return new Set(
    flattenTree(tree)
      .filter((e) => e.rootKind === "bar" && e.path[1] === INBOX_TITLE)
      .map((e) => e.norm),
  );
}

/** Folder ids of every bar folder titled Eingang and all folders inside it. */
export function inboxFolderIds(tree: Node[]): Set<string> {
  const out = new Set<string>();
  const add = (n: Node): void => {
    if (n.url !== undefined) return;
    out.add(n.id);
    for (const c of n.children ?? []) add(c);
  };
  const bar = rootFolders(tree).find((n) => n.id === findRoots(tree).bar);
  for (const c of bar?.children ?? []) if (c.url === undefined && c.title === INBOX_TITLE) add(c);
  return out;
}

/**
 * Deletes `suggestions:<norm>` for each norm that no bookmark in Eingang has any more (bookmark removed or
 * moved out of Eingang). `tree`: the current tree, if the caller already read it.
 */
export async function dropStaleSuggestions(
  norms: string[],
  api: BookmarksApi,
  storage: { remove(keys: string[]): Promise<void> },
  tree?: Node[],
): Promise<void> {
  if (norms.length === 0) return;
  const inbox = inboxNorms(tree ?? (await api.getTree()));
  const stale = [...new Set(norms)].filter((n) => !inbox.has(n)).map(suggestionKey);
  if (stale.length > 0) await storage.remove(stale);
}

export interface VectorSource {
  /** cached bookmark vectors per norm (missing ones when the model fails) */
  getVectors: (entries: BookmarkEntry[]) => Promise<Map<string, Float32Array>>;
  embed: (texts: string[]) => Promise<Float32Array[]>;
}

export const toExample = (e: BookmarkEntry, category: string, vec?: Float32Array): LabeledExample => ({
  norm: e.norm,
  host: hostOf(e.norm),
  text: bookmarkText(e),
  category,
  ...(vec ? { vec } : {}),
});

/** Description vectors per category (Eingang left out); empty if the model fails. */
export async function categoryVectors(categories: Settings["categories"], embed: VectorSource["embed"]): Promise<Map<string, Float32Array>> {
  const cats = categories.filter((c) => c.name !== INBOX_TITLE);
  if (cats.length === 0) return new Map();
  try {
    const vecs = await embed(cats.map(categoryText));
    if (vecs.length !== cats.length) return new Map();
    return new Map(cats.map((c, i) => [c.name, vecs[i]!]));
  } catch (err) {
    console.warn("Bookmark5: category vectors unavailable, classifying without the model", err);
    return new Map();
  }
}

/**
 * Classifier over the live tree, cached until `invalidate()` (call it on bookmark and settings changes).
 * Category description vectors are cached by a hash of the categories. Without the model it classifies
 * without vectors (rules + naive Bayes).
 */
export function createRuntimeClassifier(deps: VectorSource & { api: BookmarksApi; settings: () => Promise<Settings> }) {
  let cached: Promise<{ ctx: ClassifierContext; entries: Map<string, BookmarkEntry> }> | null = null;
  const descCache = new Map<string, Map<string, Float32Array>>();

  const descVecs = async (categories: Settings["categories"]): Promise<Map<string, Float32Array>> => {
    const key = fnv1a(JSON.stringify(categories));
    const hit = descCache.get(key);
    if (hit) return hit;
    const vecs = await categoryVectors(categories, deps.embed);
    if (vecs.size > 0) {
      descCache.clear();
      descCache.set(key, vecs);
    }
    return vecs;
  };

  const build = async () => {
    const [tree, settings] = await Promise.all([deps.api.getTree(), deps.settings()]);
    const labeled = labeledEntries(tree, categoryNames(settings));
    const vecs = await deps.getVectors(labeled.map((l) => l.entry));
    const ctx = buildClassifierContext(
      labeled.map((l) => toExample(l.entry, l.category, vecs.get(l.entry.norm))),
      await descVecs(settings.categories),
    );
    return { ctx, entries: new Map(flattenTree(tree).map((e) => [e.id, e])) };
  };

  return {
    invalidate(): void {
      cached = null;
    },
    async classify(id: string): Promise<ClassifyResult> {
      const p = (cached ??= build());
      let state: Awaited<typeof p>;
      try {
        state = await p;
      } catch (err) {
        if (cached === p) cached = null;
        throw err;
      }
      const entry = state.entries.get(id);
      if (!entry) throw new Error(`bookmark ${id} not found`);
      const vec = (await deps.getVectors([entry])).get(entry.norm);
      return classify({ norm: entry.norm, host: hostOf(entry.norm), text: bookmarkText(entry), ...(vec ? { vec } : {}) }, state.ctx);
    },
  };
}
