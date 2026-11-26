import { categoryVectors, toExample, type VectorSource } from "./autosort";
import { buildClassifierContext, classify } from "./classify/combine";
import { hostOf } from "./classify/rules";
import { bookmarkText } from "./classify/text";
import { DEFAULT_CATEGORIES } from "./default-categories";
import { rebuildEntries } from "./rebuild";
import type { Settings } from "./settings";
import { INBOX_TITLE, type Assignment, type BookmarkEntry } from "./types";

type Node = chrome.bookmarks.BookmarkTreeNode;

/** Bookmarks embedded per getVectors call, so progress can be shown (~1100 texts take ~35 s). */
export const SUGGEST_CHUNK = 64;

export interface SuggestStats {
  /** bookmarks (distinct normalized URLs) in the suggestion */
  total: number;
  /** of those, sent to Eingang */
  toInbox: number;
  /** false if neither bookmark nor category vectors were available (rules / naive Bayes only) */
  usedModel: boolean;
}

export interface SuggestResult {
  assignment: Assignment;
  stats: SuggestStats;
}

/** Share of suggestions going to Eingang above which step 2 warns. */
export const SUGGEST_INBOX_WARN_SHARE = 0.5;

/** Warnings step 2 shows after "Suggest automatically". */
export function suggestWarnings(stats: SuggestStats): { noModel: boolean; mostlyInbox: boolean } {
  return {
    noModel: !stats.usedModel,
    mostlyInbox: stats.total > 0 && stats.toInbox / stats.total > SUGGEST_INBOX_WARN_SHARE,
  };
}

/** Category path of a bookmark that already sits in a category-named bar folder, else undefined. */
function existingPath(e: BookmarkEntry, categories: Assignment["categories"]): string | undefined {
  if (e.rootKind !== "bar") return undefined;
  const cat = categories.find((c) => c.name === e.path[1] && c.name !== INBOX_TITLE);
  if (!cat) return undefined;
  const child = cat.children?.find((ch) => ch.name === e.path[2]);
  return child ? `${cat.name}/${child.name}` : cat.name;
}

/**
 * "Suggest automatically" in the rebuild wizard: an Assignment built from the current tree.
 * Categories = settings.categories if present, else the built-in defaults. A bookmark already in a
 * category-named bar folder keeps that path (confidence 1) and serves as labeled example; every other
 * bookmark is classified (description similarity, plus kNN / rules / naive Bayes from the labeled ones if
 * they cover at least two categories);
 * confidence < autoThreshold → Eingang. Without the model it classifies without vectors (stats.usedModel false).
 */
export async function suggestAssignment(
  tree: Node[],
  settings: Settings,
  deps: VectorSource,
  onProgress: (done: number, total: number) => void,
): Promise<SuggestResult> {
  const categories = structuredClone(settings.categories.length > 0 ? settings.categories : DEFAULT_CATEGORIES);
  const entries = rebuildEntries(tree);

  const vecs = new Map<string, Float32Array>();
  onProgress(0, entries.length);
  for (let i = 0; i < entries.length; i += SUGGEST_CHUNK) {
    const chunk = entries.slice(i, i + SUGGEST_CHUNK);
    for (const [norm, v] of await deps.getVectors(chunk)) vecs.set(norm, v);
    onProgress(Math.min(entries.length, i + SUGGEST_CHUNK), entries.length);
  }

  const labeled = entries.flatMap((e) => {
    const path = existingPath(e, categories);
    return path === undefined ? [] : [{ e, path }];
  });
  const examples = labeled.map(({ e, path }) => toExample(e, path.split("/")[0]!, vecs.get(e.norm)));
  // Examples of a single category would make kNN / naive Bayes vote 100 % for it: then descriptions only.
  const usable = new Set(examples.map((x) => x.category)).size >= 2 ? examples : [];
  const catVecs = await categoryVectors(categories, deps.embed);
  const ctx = buildClassifierContext(usable, catVecs);

  const items: Assignment["items"] = {};
  for (const { e, path } of labeled) items[e.norm] ??= { path, confidence: 1 };
  for (const e of entries) {
    if (items[e.norm]) continue;
    const vec = vecs.get(e.norm);
    const r = classify({ norm: e.norm, host: hostOf(e.norm), text: bookmarkText(e), ...(vec ? { vec } : {}) }, ctx);
    const top = r.ranked[0];
    const confidence = r.confidence;
    items[e.norm] =
      top && top.category !== INBOX_TITLE && r.confidence >= settings.autoThreshold
        ? { path: top.category, confidence }
        : { path: INBOX_TITLE, confidence };
  }
  const all = Object.values(items);
  return {
    assignment: { version: 1, categories, items, keepInBar: [...settings.keepInBar] },
    stats: {
      total: all.length,
      toInbox: all.filter((i) => i.path === INBOX_TITLE).length,
      usedModel: vecs.size > 0 || catVecs.size > 0,
    },
  };
}
