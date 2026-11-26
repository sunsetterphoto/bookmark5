import { parseCategories } from "./settings";
import { INBOX_TITLE, type Assignment } from "./types";

/** Target value meaning "stays in the bookmarks bar root" (never a valid folder title). */
export const KEEP_IN_BAR = "\u0000bar";

export type ParseResult =
  | { ok: true; assignment: Assignment }
  | { ok: false; error: "json" | "version" | "categories" | "items" | "keepInBar"; detail?: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Parses and validates an assignment file (e.g. seed-assignment.json). */
export function parseAssignment(text: string): ParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: "json" };
  }
  if (!isObj(raw) || raw.version !== 1) return { ok: false, error: "version" };
  const categories = parseCategories(raw.categories);
  if (!categories) return { ok: false, error: "categories" };
  if (!isObj(raw.items)) return { ok: false, error: "items" };
  const items: Assignment["items"] = {};
  for (const [norm, v] of Object.entries(raw.items)) {
    if (
      !isObj(v) ||
      typeof v.path !== "string" ||
      !v.path ||
      typeof v.confidence !== "number" ||
      !(v.confidence >= 0 && v.confidence <= 1)
    ) {
      return { ok: false, error: "items", detail: norm };
    }
    items[norm] = { path: v.path, confidence: v.confidence };
  }
  const a: Assignment = { version: 1, categories, items };
  if (raw.keepInBar !== undefined) {
    if (!Array.isArray(raw.keepInBar) || !raw.keepInBar.every((x) => typeof x === "string")) {
      return { ok: false, error: "keepInBar" };
    }
    a.keepInBar = raw.keepInBar as string[];
  }
  return { ok: true, assignment: a };
}

/** All category paths ("KI", "Eigene Projekte", "Eigene Projekte/Website"), Eingang always included. */
export function categoryPaths(a: Assignment): string[] {
  const out: string[] = [];
  for (const c of a.categories) {
    out.push(c.name);
    for (const ch of c.children ?? []) out.push(`${c.name}/${ch.name}`);
  }
  if (!out.includes(INBOX_TITLE)) out.push(INBOX_TITLE);
  return out;
}

/** Where a bookmark with this norm ends up: KEEP_IN_BAR, its category path, or Eingang. */
export function targetOf(a: Assignment, norm: string): string {
  if (a.keepInBar?.includes(norm)) return KEEP_IN_BAR;
  return a.items[norm]?.path ?? INBOX_TITLE;
}

/** Sets the target of the given norms; a previous confidence is kept (1 for new entries). */
export function setTarget(a: Assignment, norms: string[], target: string): Assignment {
  const set = new Set(norms);
  const items = { ...a.items };
  let keep = (a.keepInBar ?? []).filter((n) => !set.has(n));
  if (target === KEEP_IN_BAR) {
    keep = [...keep, ...set];
  } else {
    for (const n of set) items[n] = { path: target, confidence: items[n]?.confidence ?? 1 };
  }
  return { ...a, items, keepInBar: keep };
}

/** Name usable as a new (sub)category title under `parent` (top level if undefined). */
export function isValidName(a: Assignment, name: string, parent?: string): boolean {
  const n = name.trim();
  if (!n || n.includes("/") || n === KEEP_IN_BAR) return false;
  if (parent === undefined) return !a.categories.some((c) => c.name === n) && n !== INBOX_TITLE;
  const p = a.categories.find((c) => c.name === parent);
  return !!p && !(p.children ?? []).some((c) => c.name === n);
}

export function addCategory(a: Assignment, name: string, parent?: string): Assignment {
  const n = name.trim();
  if (!isValidName(a, n, parent)) return a;
  if (parent === undefined) return { ...a, categories: [...a.categories, { name: n, description: "" }] };
  return {
    ...a,
    categories: a.categories.map((c) => (c.name === parent ? { ...c, children: [...(c.children ?? []), { name: n }] } : c)),
  };
}

const mapPaths = (a: Assignment, fn: (path: string) => string): Assignment["items"] => {
  const items: Assignment["items"] = {};
  for (const [norm, v] of Object.entries(a.items)) items[norm] = { ...v, path: fn(v.path) };
  return items;
};

const split = (path: string): [string, string | undefined] => {
  const i = path.indexOf("/");
  return i < 0 ? [path, undefined] : [path.slice(0, i), path.slice(i + 1)];
};

/** Renames a category or subcategory; assigned items follow. Eingang cannot be renamed. */
export function renameCategory(a: Assignment, path: string, newName: string): Assignment {
  const n = newName.trim();
  const [top, child] = split(path);
  if (path === INBOX_TITLE || n === (child ?? top)) return a;
  if (!isValidName(a, n, child === undefined ? undefined : top)) return a;
  const next = child === undefined ? n : `${top}/${n}`;
  const categories = a.categories.map((c) => {
    if (c.name !== top) return c;
    if (child === undefined) return { ...c, name: n };
    return { ...c, children: (c.children ?? []).map((ch) => (ch.name === child ? { name: n } : ch)) };
  });
  const items = mapPaths(a, (p) => (p === path ? next : p.startsWith(path + "/") ? next + p.slice(path.length) : p));
  return { ...a, categories, items };
}

/** Deletes a category (its items go to Eingang) or a subcategory (its items go to the parent). */
export function deleteCategory(a: Assignment, path: string): Assignment {
  if (path === INBOX_TITLE) return a;
  const [top, child] = split(path);
  const fallback = child === undefined ? INBOX_TITLE : top;
  const categories =
    child === undefined
      ? a.categories.filter((c) => c.name !== top)
      : a.categories.map((c) => (c.name === top ? { ...c, children: (c.children ?? []).filter((ch) => ch.name !== child) } : c));
  const items = mapPaths(a, (p) => (p === path || p.startsWith(path + "/") ? fallback : p));
  return { ...a, categories, items };
}
