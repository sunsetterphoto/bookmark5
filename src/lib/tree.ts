import type { BookmarkEntry } from "./types";
import { normalizeUrl } from "./url";

type Node = chrome.bookmarks.BookmarkTreeNode;
type Roots = { bar: string; other: string; mobile: string };

const folderTypeOf = (n: Node): string | undefined => (n as { folderType?: string }).folderType;

export function rootFolders(roots: Node[]): Node[] {
  // The tree is usually [invisible root]; tolerate being handed the root folders directly.
  const first = roots[0];
  if (roots.length === 1 && first && !first.url && first.children && !folderTypeOf(first) && first.id === "0") {
    return first.children;
  }
  return roots;
}

export function findRoots(roots: Node[]): Roots {
  const top = rootFolders(roots);
  const find = (type: string, fallback: string): string =>
    top.find((n) => folderTypeOf(n) === type)?.id ?? fallback;
  return { bar: find("bookmarks-bar", "1"), other: find("other", "2"), mobile: find("mobile", "3") };
}

export function flattenTree(roots: Node[]): BookmarkEntry[] {
  const ids = findRoots(roots);
  const out: BookmarkEntry[] = [];
  const walk = (node: Node, path: string[], rootKind: BookmarkEntry["rootKind"]): void => {
    if (node.url !== undefined) {
      out.push({
        id: node.id,
        parentId: node.parentId ?? "",
        url: node.url,
        norm: normalizeUrl(node.url),
        title: node.title || node.url,
        dateAdded: node.dateAdded ?? 0,
        path,
        rootKind,
      });
      return;
    }
    const childPath = [...path, node.title];
    for (const c of node.children ?? []) walk(c, childPath, rootKind);
  };
  for (const top of rootFolders(roots)) {
    const rootKind = top.id === ids.other ? "other" : top.id === ids.mobile ? "mobile" : "bar";
    if (top.url !== undefined) {
      walk(top, [], rootKind);
      continue;
    }
    for (const c of top.children ?? []) walk(c, [top.title], rootKind);
  }
  return out;
}

export function categoryFolders(
  roots: Node[],
): { id: string; title: string; children: { id: string; title: string }[] }[] {
  const barId = findRoots(roots).bar;
  const bar = rootFolders(roots).find((n) => n.id === barId);
  return (bar?.children ?? [])
    .filter((n) => n.url === undefined)
    .map((n) => ({
      id: n.id,
      title: n.title,
      children: (n.children ?? []).filter((c) => c.url === undefined).map((c) => ({ id: c.id, title: c.title })),
    }));
}
