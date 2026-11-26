import { describe, expect, it, vi } from "vitest";
import {
  buildRows,
  createFavoriteWriter,
  effectiveSelection,
  initialView,
  markFavorites,
  shouldAutoOpenWizard,
  validateStartView,
  parseDropPayload,
  selectRows,
  sortRows,
  validateSort,
  validateView,
  type Row,
} from "../src/newtab/state";

type N = chrome.bookmarks.BookmarkTreeNode;
const f = (id: string, title: string, children: N[], folderType?: string): N =>
  ({ id, title, children, dateAdded: 1, ...(folderType ? { folderType } : {}) }) as N;
const b = (id: string, parentId: string, title: string, url: string, dateAdded = 100): N =>
  ({ id, parentId, title, url, dateAdded }) as N;

const tree = (): N[] => [
  f("0", "", [
    f(
      "1",
      "Bar",
      [
        b("10", "1", "Top", "https://www.top.example/", 50),
        f("11", "KI", [
          b("12", "11", "Model", "https://ai.example/model", 60),
          f("13", "Tools", [b("14", "13", "", "javascript:void(0)", 70)]),
        ]),
        f("15", "Eingang", [b("16", "15", "New", "http://192.0.2.10:8080/", 80)]),
      ],
      "bookmarks-bar",
    ),
    f("2", "Other", [b("20", "2", "O", "https://o.example/", 90)], "other"),
    f("3", "Mobile", [], "mobile"),
  ]),
];

const rowsOf = (): Row[] =>
  buildRows(
    tree(),
    new Map([["https://ai.example/model", { count: 5, lastVisit: 999 }]]),
    new Map([["https://top.example", 10]]),
  );

describe("buildRows", () => {
  const rows = rowsOf();
  it("hides everything under the .bookmark5 settings folder", () => {
    const t = tree();
    const other = t[0]!.children![1]!;
    other.children!.push(
      f("21", ".bookmark5", [b("22", "21", "Bookmark5-Einstellungen", "data:application/json;base64,e30")]),
    );
    const ids = buildRows(t, new Map(), new Map()).map((r) => r.id);
    expect(ids).not.toContain("22");
    expect(ids).toContain("20");
    const onlySettings = tree();
    onlySettings[0]!.children![1]!.children = [f("21", ".bookmark5", [b("22", "21", "S", "data:,x")])];
    expect(buildRows(onlySettings, new Map(), new Map()).some((r) => r.folderIds.includes("2"))).toBe(false);
  });

  const byId = (id: string) => rows.find((r) => r.id === id)!;

  it("adds clicks, added, domain, path and category", () => {
    expect(byId("12")).toMatchObject({ clicks: 5, lastVisit: 999, added: 60, domain: "ai.example", category: "KI" });
    expect(byId("10")).toMatchObject({ clicks: 0, lastVisit: 0, added: 10, domain: "top.example", category: "" });
    expect(byId("14").oldPath).toBe("Bar / KI / Tools");
    expect(byId("14").category).toBe("KI");
    expect(byId("14").domain).toBe("");
    expect(byId("20").category).toBe("");
  });
  it("collects all ancestor folder ids including the root folder", () => {
    expect(byId("14").folderIds).toEqual(["13", "11", "1"]);
    expect(byId("10").folderIds).toEqual(["1"]);
    expect(byId("20").folderIds).toEqual(["2"]);
  });
});

const row = (id: string, p: Partial<Row> = {}): Row => ({
  id,
  parentId: "1",
  url: `https://${id}.example/`,
  norm: `https://${id}.example`,
  title: id,
  dateAdded: 0,
  path: ["Bar"],
  rootKind: "bar",
  clicks: 0,
  lastVisit: 0,
  added: 0,
  category: "",
  domain: `${id}.example`,
  oldPath: "Bar",
  folderIds: ["1"],
  favorite: false,
  ...p,
});

describe("selectRows", () => {
  it("category view includes subfolders and works for root folders", () => {
    const rows = rowsOf();
    const ids = (folderId: string) => selectRows(rows, { kind: "category", folderId }, "").map((r) => r.id);
    expect(ids("11")).toEqual(["12", "14"]);
    expect(ids("13")).toEqual(["14"]);
    expect(ids("2")).toEqual(["20"]);
    expect(ids("1")).toEqual(["10", "12", "14", "16"]);
  });
  it("inbox view lists bookmarks in the bar's Eingang folder", () => {
    expect(selectRows(rowsOf(), { kind: "inbox" }, "").map((r) => r.id)).toEqual(["16"]);
    const noInbox = rowsOf().filter((r) => r.category !== "Eingang");
    expect(selectRows(noInbox, { kind: "inbox" }, "")).toEqual([]);
  });
  it("bar root view lists only bookmarks directly in the bookmarks bar", () => {
    expect(selectRows(rowsOf(), { kind: "barRoot" }, "").map((r) => r.id)).toEqual(["10"]);
    expect(selectRows(rowsOf(), { kind: "barRoot" }, "nomatch")).toEqual([]);
  });
  it("all view returns everything", () => {
    expect(selectRows(rowsOf(), { kind: "all" }, "")).toHaveLength(5);
  });
  it("search: case-insensitive, every term must match title, url or domain", () => {
    const rows = [
      row("a", { title: "Zettelkastenmethode erklärt", domain: "heise.de", url: "https://heise.de/x" }),
      row("b", { title: "Zettel und Stift", domain: "other.example" }),
      row("c", { title: "Nothing", url: "https://heise.de/zettel" }),
    ];
    const q = (s: string) => selectRows(rows, { kind: "all" }, s).map((r) => r.id);
    expect(q("heise zettel")).toEqual(["a", "c"]);
    expect(q("  ZETTEL   ")).toEqual(["a", "b", "c"]);
    expect(q("other.example")).toEqual(["b"]);
    expect(q("heise missing")).toEqual([]);
  });
  it("frequent: top 50 by clicks, only clicked ones", () => {
    const rows = Array.from({ length: 60 }, (_, i) => row(`r${i}`, { clicks: i }));
    const out = selectRows(rows, { kind: "frequent" }, "");
    expect(out).toHaveLength(50);
    expect(out[0]!.clicks).toBe(59);
    expect(out[49]!.clicks).toBe(10);
    const few = selectRows([row("x", { clicks: 0 }), row("y", { clicks: 2 })], { kind: "frequent" }, "");
    expect(few.map((r) => r.id)).toEqual(["y"]);
  });
  it("recent: 50 newest by added", () => {
    const rows = Array.from({ length: 60 }, (_, i) => row(`r${i}`, { added: i * 1000 }));
    const out = selectRows(rows, { kind: "recent" }, "");
    expect(out).toHaveLength(50);
    expect(out[0]!.id).toBe("r59");
    expect(out[49]!.id).toBe("r10");
  });
  it("frequent/recent apply the search before the limit", () => {
    const rows = [
      ...Array.from({ length: 60 }, (_, i) => row(`r${i}`, { added: 1000 + i, clicks: 100 + i })),
      row("old", { title: "needle", added: 1, clicks: 1 }),
    ];
    expect(selectRows(rows, { kind: "recent" }, "needle").map((r) => r.id)).toEqual(["old"]);
    expect(selectRows(rows, { kind: "frequent" }, "needle").map((r) => r.id)).toEqual(["old"]);
  });
});

describe("sortRows", () => {
  const rows = [
    row("1", {
      title: "beta",
      domain: "b.example",
      category: "News",
      added: 3,
      clicks: 1,
      lastVisit: 30,
      oldPath: "Bar / Y",
    }),
    row("2", {
      title: "Alpha",
      domain: "c.example",
      category: "KI",
      added: 1,
      clicks: 3,
      lastVisit: 10,
      oldPath: "Bar / X",
    }),
    row("3", {
      title: "gamma",
      domain: "a.example",
      category: "Zeug",
      added: 2,
      clicks: 2,
      lastVisit: 20,
      oldPath: "Bar / Z",
    }),
  ];
  const ids = (k: Parameters<typeof sortRows>[1], d: "asc" | "desc" = "asc") => sortRows(rows, k, d).map((r) => r.id);

  it("sorts by each key in both directions", () => {
    expect(ids("title")).toEqual(["2", "1", "3"]);
    expect(ids("title", "desc")).toEqual(["3", "1", "2"]);
    expect(ids("domain")).toEqual(["3", "1", "2"]);
    expect(ids("category")).toEqual(["2", "1", "3"]);
    expect(ids("added")).toEqual(["2", "3", "1"]);
    expect(ids("added", "desc")).toEqual(["1", "3", "2"]);
    expect(ids("clicks")).toEqual(["1", "3", "2"]);
    expect(ids("lastVisit", "desc")).toEqual(["1", "3", "2"]);
    expect(ids("oldPath")).toEqual(["2", "1", "3"]);
  });
  it("does not mutate the input", () => {
    sortRows(rows, "title", "asc");
    expect(rows.map((r) => r.id)).toEqual(["1", "2", "3"]);
  });
  it("is stable in both directions", () => {
    const same = ["a", "b", "c", "d"].map((id) => row(id, { clicks: 7 }));
    expect(sortRows(same, "clicks", "asc").map((r) => r.id)).toEqual(["a", "b", "c", "d"]);
    expect(sortRows(same, "clicks", "desc").map((r) => r.id)).toEqual(["a", "b", "c", "d"]);
  });
  it("sorts umlauts with their base letter (German collation)", () => {
    const r = ["Zebra", "Äpfel", "Bern", "Apfel"].map((title) => row(title, { title }));
    expect(sortRows(r, "title", "asc").map((x) => x.title)).toEqual(["Apfel", "Äpfel", "Bern", "Zebra"]);
  });
});

describe("parseDropPayload", () => {
  const known = new Set(["1", "2"]);
  it("keeps only known string ids", () => {
    expect(parseDropPayload('["1","2","99"]', known)).toEqual(["1", "2"]);
  });
  it("rejects malformed or wrongly shaped payloads", () => {
    expect(parseDropPayload("not json", known)).toEqual([]);
    expect(parseDropPayload('{"id":"1"}', known)).toEqual([]);
    expect(parseDropPayload('["1", 2]', known)).toEqual([]);
    expect(parseDropPayload("null", known)).toEqual([]);
  });
});

describe("effectiveSelection", () => {
  it("returns only visible selected ids in display order", () => {
    const visible = [row("b"), row("a"), row("c")];
    expect(effectiveSelection(new Set(["a", "b", "hidden"]), visible)).toEqual(["b", "a"]);
    expect(effectiveSelection(new Set(["hidden"]), visible)).toEqual([]);
  });
});

describe("validateView / validateSort", () => {
  it("accepts known views and rejects anything else", () => {
    expect(validateView({ kind: "recent" })).toEqual({ kind: "recent" });
    expect(validateView({ kind: "barRoot" })).toEqual({ kind: "barRoot" });
    expect(validateView({ kind: "category", folderId: "11" })).toEqual({ kind: "category", folderId: "11" });
    expect(validateView({ kind: "category" })).toBeNull();
    expect(validateView({ kind: "category", folderId: 5 })).toBeNull();
    expect(validateView({ kind: "bogus" })).toBeNull();
    expect(validateView("all")).toBeNull();
    expect(validateView(null)).toBeNull();
  });
  it("accepts known sort keys and directions only", () => {
    expect(validateSort({ key: "clicks", dir: "asc" })).toEqual({ key: "clicks", dir: "asc" });
    expect(validateSort({ key: "url", dir: "asc" })).toBeNull();
    expect(validateSort({ key: "title", dir: "up" })).toBeNull();
    expect(validateSort([])).toBeNull();
  });
});

describe("favorites in rows", () => {
  it("buildRows marks rows whose norm is a favorite, including two bookmarks sharing a norm", () => {
    const t = tree();
    t[0]!.children![1]!.children!.push(b("21", "2", "Model again", "https://ai.example/model#x"));
    const rows = buildRows(t, new Map(), new Map(), new Set(["https://ai.example/model"]));
    const fav = rows.filter((r) => r.favorite).map((r) => r.id);
    expect(fav.sort()).toEqual(["12", "21"]);
    expect(rows.find((r) => r.id === "10")?.favorite).toBe(false);
    expect(buildRows(tree(), new Map(), new Map()).every((r) => r.favorite === false)).toBe(true);
  });

  it("selectRows for favorites returns only favorites, in row order", () => {
    const rows = buildRows(tree(), new Map(), new Map(), new Set(["https://o.example", "https://top.example"]));
    expect(selectRows(rows, { kind: "favorites" }, "").map((r) => r.id)).toEqual(["10", "20"]);
    expect(selectRows(rows, { kind: "favorites" }, "top").map((r) => r.id)).toEqual(["10"]);
  });

  it("markFavorites keeps unchanged rows identical and flips the others", () => {
    const rows = buildRows(tree(), new Map(), new Map(), new Set(["https://o.example"]));
    const next = markFavorites(rows, new Set(["https://top.example"]));
    expect(next.find((r) => r.id === "10")?.favorite).toBe(true);
    expect(next.find((r) => r.id === "20")?.favorite).toBe(false);
    expect(next.find((r) => r.id === "12")).toBe(rows.find((r) => r.id === "12"));
  });

  it("validateView accepts favorites", () => {
    expect(validateView({ kind: "favorites" })).toEqual({ kind: "favorites" });
  });
});

describe("start view", () => {
  it("validates the stored start view, default last", () => {
    expect(validateStartView("x")).toBe("last");
    expect(validateStartView(undefined)).toBe("last");
    for (const v of ["favorites", "frequent", "recent", "all", "last"]) expect(validateStartView(v)).toBe(v);
  });
  it("picks the initial view", () => {
    expect(initialView("favorites", { kind: "all" })).toEqual({ kind: "favorites" });
    expect(initialView("recent", null)).toEqual({ kind: "recent" });
    expect(initialView("last", null)).toEqual({ kind: "frequent" });
    expect(initialView("last", { kind: "category", folderId: "11" })).toEqual({ kind: "category", folderId: "11" });
  });
});

describe("shouldAutoOpenWizard", () => {
  const s = (categories: { name: string; description: string }[]) => ({
    version: 1 as const,
    categories,
    keepInBar: [],
    autoThreshold: 0.5,
  });
  it("opens without settings or without categories unless dismissed", () => {
    expect(shouldAutoOpenWizard(undefined, false)).toBe(true);
    expect(shouldAutoOpenWizard({ ...s([]), favorites: ["https://a.example"] }, false)).toBe(true);
    expect(shouldAutoOpenWizard(s([{ name: "KI", description: "" }]), false)).toBe(false);
    expect(shouldAutoOpenWizard(undefined, true)).toBe(false);
    expect(shouldAutoOpenWizard(s([]), true)).toBe(false);
  });
});

describe("createFavoriteWriter", () => {
  const deferred = () => {
    let resolve!: (v: string[]) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<string[]>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };

  it("merges five toggles within 400 ms into one write with five ops", async () => {
    vi.useFakeTimers();
    try {
      const write = vi.fn(async (ops: readonly { norm: string; on: boolean }[]) => ops.filter((o) => o.on).map((o) => o.norm));
      const onSaved = vi.fn();
      const w = createFavoriteWriter(write, onSaved);
      for (let i = 0; i < 5; i++) {
        w.toggle({ norm: `n${i}`, on: true });
        await vi.advanceTimersByTimeAsync(50);
      }
      expect(write).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(400);
      expect(write).toHaveBeenCalledTimes(1);
      expect(write.mock.calls[0]![0]).toHaveLength(5);
      expect(onSaved).toHaveBeenCalledWith(["n0", "n1", "n2", "n3", "n4"], []);
      expect(w.pending()).toEqual([]);
      expect(w.writes()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never runs two writes at once; ops toggled meanwhile are written afterwards", async () => {
    vi.useFakeTimers();
    try {
      const first = deferred();
      const write = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(["a"]);
      const onSaved = vi.fn();
      const w = createFavoriteWriter(write, onSaved);
      w.toggle({ norm: "a", on: true });
      await vi.advanceTimersByTimeAsync(400);
      expect(write).toHaveBeenCalledTimes(1);
      w.toggle({ norm: "b", on: true });
      w.toggle({ norm: "b", on: false });
      await vi.advanceTimersByTimeAsync(1000);
      expect(write).toHaveBeenCalledTimes(1);
      expect(w.pending()).toEqual([
        { norm: "a", on: true },
        { norm: "b", on: true },
        { norm: "b", on: false },
      ]);
      first.resolve(["a"]);
      await vi.advanceTimersByTimeAsync(0);
      expect(onSaved).toHaveBeenLastCalledWith(["a"], [
        { norm: "b", on: true },
        { norm: "b", on: false },
      ]);
      await vi.advanceTimersByTimeAsync(400);
      expect(write).toHaveBeenCalledTimes(2);
      expect(write.mock.calls[1]![0]).toEqual([
        { norm: "b", on: true },
        { norm: "b", on: false },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the ops after a failed write and retries them with the next toggle", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const write = vi.fn().mockRejectedValueOnce(new Error("api")).mockResolvedValueOnce(["a", "c"]);
      const onSaved = vi.fn();
      const w = createFavoriteWriter(write, onSaved);
      w.toggle({ norm: "a", on: true });
      await vi.advanceTimersByTimeAsync(400);
      expect(write).toHaveBeenCalledTimes(1);
      expect(onSaved).not.toHaveBeenCalled();
      expect(w.pending()).toEqual([{ norm: "a", on: true }]);
      await vi.advanceTimersByTimeAsync(5000);
      expect(write).toHaveBeenCalledTimes(1); // no retry loop on its own
      w.toggle({ norm: "c", on: true });
      await vi.advanceTimersByTimeAsync(400);
      expect(write).toHaveBeenCalledTimes(2);
      expect(write.mock.calls[1]![0]).toEqual([
        { norm: "a", on: true },
        { norm: "c", on: true },
      ]);
      expect(onSaved).toHaveBeenCalledWith(["a", "c"], []);
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it("flush() writes immediately (page hide)", async () => {
    const write = vi.fn(async () => ["a"]);
    const w = createFavoriteWriter(write, () => {});
    w.toggle({ norm: "a", on: true });
    w.flush();
    expect(write).toHaveBeenCalledTimes(1);
    w.dispose();
  });
});
