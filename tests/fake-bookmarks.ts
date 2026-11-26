import type { BookmarksApi } from "../src/lib/bookmarks-api";

type Node = chrome.bookmarks.BookmarkTreeNode;
type Call = { method: string; args: unknown[] };

const ROOT_IDS = ["0", "1", "2", "3"];

/** In-memory BookmarksApi that mimics Chrome closely enough for tests. */
export interface FakeBookmarks extends BookmarksApi {
  calls: Call[];
}

export function createFakeBookmarks(): FakeBookmarks {
  const nodes = new Map<string, Node>();
  let nextId = 100;
  const mk = (id: string, parentId: string | undefined, title: string, extra: Record<string, unknown> = {}): Node => {
    const n = { id, title, dateAdded: Date.now(), ...(parentId !== undefined ? { parentId } : {}), ...extra } as Node;
    nodes.set(id, n);
    return n;
  };
  const root = mk("0", undefined, "", { children: [] });
  const link = (child: Node, parent: Node, index?: number): void => {
    const list = (parent.children ??= []);
    const at = index === undefined || index > list.length ? list.length : Math.max(0, index);
    list.splice(at, 0, child);
    child.parentId = parent.id;
    list.forEach((c, i) => (c.index = i));
  };
  const unlink = (child: Node): void => {
    const parent = nodes.get(child.parentId ?? "");
    if (!parent?.children) return;
    parent.children = parent.children.filter((c) => c !== child);
    parent.children.forEach((c, i) => (c.index = i));
  };
  for (const [id, title, folderType] of [
    ["1", "Lesezeichenleiste", "bookmarks-bar"],
    ["2", "Weitere Lesezeichen", "other"],
    ["3", "Mobile Lesezeichen", "mobile"],
  ] as const) {
    link(mk(id, "0", title, { children: [], folderType }), root);
  }
  const get = (id: string): Node => {
    const n = nodes.get(id);
    if (!n) throw new Error(`Can't find bookmark for id ${id}.`);
    return n;
  };
  const clone = (n: Node): Node => ({ ...n, ...(n.children ? { children: n.children.map(clone) } : {}) });
  /** Like Chrome's getChildren: child nodes without their own `children`. */
  const shallow = (n: Node): Node => {
    const { children: _children, ...rest } = n;
    return { ...rest } as Node;
  };

  const calls: Call[] = [];
  const rec = <T>(method: string, args: unknown[], fn: () => T): Promise<T> => {
    calls.push({ method, args });
    try {
      return Promise.resolve(fn());
    } catch (e) {
      return Promise.reject(e);
    }
  };

  return {
    calls,
    getTree: () => rec("getTree", [], () => [clone(root)]),
    getChildren: (id) => rec("getChildren", [id], () => (get(id).children ?? []).map(shallow)),
    create: (d) =>
      rec("create", [d], () => {
        const parent = get(d.parentId ?? "2");
        if (parent.id === "0") throw new Error("Can't modify the root bookmark folders.");
        if (parent.url !== undefined) throw new Error("Parent is not a folder.");
        const id = String(nextId++);
        const n = mk(id, undefined, d.title ?? "", d.url !== undefined ? { url: d.url } : { children: [] });
        link(n, parent, d.index);
        return clone(n);
      }),
    move: (id, d) =>
      rec("move", [id, d], () => {
        const n = get(id);
        if (ROOT_IDS.includes(id)) throw new Error("Can't modify the root bookmark folders.");
        const parent = get(d.parentId ?? n.parentId ?? "2");
        if (parent.url !== undefined) throw new Error("Parent is not a folder.");
        if (parent.id === "0") throw new Error("Can't modify the root bookmark folders.");
        for (let p: Node | undefined = parent; p; p = nodes.get(p.parentId ?? "")) {
          if (p.id === id) throw new Error("Can't move a folder into itself or its descendant.");
        }
        unlink(n);
        link(n, parent, d.index);
        return clone(n);
      }),
    update: (id, c) =>
      rec("update", [id, c], () => {
        const n = get(id);
        if (c.title !== undefined) n.title = c.title;
        if (c.url !== undefined) n.url = c.url;
        return clone(n);
      }),
    remove: (id) =>
      rec("remove", [id], () => {
        const n = get(id);
        if (ROOT_IDS.includes(id)) throw new Error("Can't modify the root bookmark folders.");
        if (n.children && n.children.length > 0) throw new Error("Can't remove non-empty folder (use recursive remove).");
        unlink(n);
        nodes.delete(id);
      }),
  };
}
