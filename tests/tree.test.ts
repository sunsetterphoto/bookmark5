import { describe, expect, it } from "vitest";
import { categoryFolders, findRoots, flattenTree } from "../src/lib/tree";

type N = chrome.bookmarks.BookmarkTreeNode;
const f = (id: string, title: string, children: N[], folderType?: string): N =>
  ({ id, title, children, dateAdded: 1, ...(folderType ? { folderType } : {}) }) as N;
const b = (id: string, parentId: string, title: string, url: string, dateAdded = 100): N =>
  ({ id, parentId, title, url, dateAdded }) as N;

const root = (): N[] => [
  f("0", "", [
    f("1", "Lesezeichenleiste", [
      b("10", "1", "Heise", "https://heise.de/", 111),
      f("11", "KI", [
        b("12", "11", "", "http://192.168.1.10:8080/", 222),
        f("13", "Tools", [b("14", "13", "JS", "javascript:void(0)")]),
      ]),
      f("15", "Empty", []),
    ], "bookmarks-bar"),
    f("2", "Weitere", [b("20", "2", "O", "https://o.example/")], "other"),
    f("3", "Mobil", [b("30", "3", "M", "https://m.example/")], "mobile"),
  ]),
];

describe("flattenTree", () => {
  const entries = flattenTree(root());
  const byId = (id: string) => entries.find((e) => e.id === id)!;

  it("returns only bookmarks", () => {
    expect(entries.map((e) => e.id).sort()).toEqual(["10", "12", "14", "20", "30"]);
  });
  it("builds paths from the root folder title down to the parent", () => {
    expect(byId("10").path).toEqual(["Lesezeichenleiste"]);
    expect(byId("12").path).toEqual(["Lesezeichenleiste", "KI"]);
    expect(byId("14").path).toEqual(["Lesezeichenleiste", "KI", "Tools"]);
  });
  it("sets rootKind", () => {
    expect(byId("10").rootKind).toBe("bar");
    expect(byId("20").rootKind).toBe("other");
    expect(byId("30").rootKind).toBe("mobile");
  });
  it("falls back to url for empty title and fills fields", () => {
    const e = byId("12");
    expect(e.title).toBe("http://192.168.1.10:8080/");
    expect(e.parentId).toBe("11");
    expect(e.norm).toBe("https://192.168.1.10:8080");
    expect(e.dateAdded).toBe(222);
    expect(byId("14").title).toBe("JS");
    expect(byId("14").norm).toBe("javascript:void(0)");
  });
  it("uses id fallbacks when folderType is missing", () => {
    const r = root();
    for (const n of r[0]!.children!) delete (n as { folderType?: string }).folderType;
    const e = flattenTree(r);
    expect(e.find((x) => x.id === "20")!.rootKind).toBe("other");
    expect(e.find((x) => x.id === "30")!.rootKind).toBe("mobile");
    expect(e.find((x) => x.id === "10")!.rootKind).toBe("bar");
  });
});

describe("findRoots", () => {
  it("finds by folderType", () => {
    expect(findRoots(root())).toEqual({ bar: "1", other: "2", mobile: "3" });
  });
  it("falls back to ids", () => {
    expect(findRoots([f("0", "", [f("x", "a", []) ])])).toEqual({ bar: "1", other: "2", mobile: "3" });
  });
  it("follows folderType with non-standard root ids", () => {
    const r = [
      f("0", "", [
        f("7", "Bar", [], "bookmarks-bar"),
        f("8", "Other", [], "other"),
        f("9", "Mobile", [], "mobile"),
      ]),
    ];
    expect(findRoots(r)).toEqual({ bar: "7", other: "8", mobile: "9" });
  });
  it("accepts the root folders directly without the 0 wrapper", () => {
    const r = [
      f("7", "Bar", [b("70", "7", "A", "https://a.example/")], "bookmarks-bar"),
      f("8", "Other", [b("80", "8", "B", "https://b.example/")], "other"),
    ];
    expect(findRoots(r)).toEqual({ bar: "7", other: "8", mobile: "3" });
    const e = flattenTree(r);
    expect(e.find((x) => x.id === "70")!.rootKind).toBe("bar");
    expect(e.find((x) => x.id === "80")!.rootKind).toBe("other");
  });
});

describe("categoryFolders", () => {
  it("lists folders under bar with one level of subfolders", () => {
    expect(categoryFolders(root())).toEqual([
      { id: "11", title: "KI", children: [{ id: "13", title: "Tools" }] },
      { id: "15", title: "Empty", children: [] },
    ]);
  });
});
