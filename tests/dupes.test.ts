import { describe, expect, it } from "vitest";
import { findDuplicates } from "../src/lib/dupes";
import { normalizeUrl } from "../src/lib/url";
import type { BookmarkEntry } from "../src/lib/types";

const e = (id: string, url: string, dateAdded: number, path: string[] = ["Lesezeichenleiste"]): BookmarkEntry => ({
  id,
  parentId: "1",
  url,
  norm: normalizeUrl(url),
  title: id,
  dateAdded,
  path,
  rootKind: "bar",
});

describe("findDuplicates", () => {
  it("groups http/https, www, trailing slash and fragment variants", () => {
    const groups = findDuplicates([
      e("a", "http://www.x.de/a/", 300),
      e("b", "https://x.de/a", 100),
      e("c", "https://x.de/a#b", 200),
      e("d", "https://other.de/", 50),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.norm).toBe("https://x.de/a");
    expect(groups[0]!.keep.id).toBe("b");
    expect(groups[0]!.remove.map((r) => r.id).sort()).toEqual(["a", "c"]);
  });

  it("does not group different query values", () => {
    expect(findDuplicates([e("a", "https://x.de/p?id=1", 1), e("b", "https://x.de/p?id=2", 2)])).toEqual([]);
  });

  it("keeps the oldest entry by default", () => {
    const [g] = findDuplicates([e("new", "https://x.de/", 500), e("old", "https://x.de", 5), e("mid", "https://www.x.de/", 50)]);
    expect(g!.keep.id).toBe("old");
  });

  it("prefers the entry in the assignment target folder over an older one", () => {
    const entries = [
      e("old", "https://x.de/", 5, ["Lesezeichenleiste", "Misc"]),
      e("inKi", "https://x.de", 500, ["Lesezeichenleiste", "KI"]),
    ];
    const [g] = findDuplicates(entries, () => "KI");
    expect(g!.keep.id).toBe("inKi");
    expect(g!.remove.map((r) => r.id)).toEqual(["old"]);
  });

  it("falls back to the oldest when no entry sits in the target folder", () => {
    const entries = [e("a", "https://x.de/", 9, ["Lesezeichenleiste", "A"]), e("b", "https://x.de", 3, ["Lesezeichenleiste", "B"])];
    expect(findDuplicates(entries, () => "KI")[0]!.keep.id).toBe("b");
  });

  it("matches nested target paths", () => {
    const entries = [
      e("a", "https://x.de/", 1, ["Lesezeichenleiste", "Eigene Projekte"]),
      e("b", "https://x.de", 9, ["Lesezeichenleiste", "Eigene Projekte", "Website"]),
    ];
    expect(findDuplicates(entries, () => "Eigene Projekte/Website")[0]!.keep.id).toBe("b");
  });

  it("only an entry under the bar root counts as sitting in the target (bar root, Eingang)", () => {
    const mobileRoot = { ...e("mob", "https://x.example/", 1, ["Mobile Lesezeichen"]), rootKind: "mobile" as const };
    const otherInbox = { ...e("oth", "https://x.example/", 2, ["Weitere Lesezeichen", "Eingang"]), rootKind: "other" as const };
    const barRoot = e("bar", "https://x.example/", 3);
    expect(findDuplicates([mobileRoot, otherInbox, barRoot], () => "")[0]!.keep.id).toBe("bar");
    const barInbox = e("inb", "https://x.example/", 4, ["Lesezeichenleiste", "Eingang"]);
    expect(findDuplicates([mobileRoot, otherInbox, barInbox], () => "Eingang")[0]!.keep.id).toBe("inb");
  });

  it("groups non-http(s) URLs only by exact raw string", () => {
    const entries = [
      e("a", "javascript:void(0)", 1),
      e("b", "javascript:void(1)", 2),
      e("c", "chrome://settings/", 3),
      e("d", "chrome://settings", 4),
      e("f", "chrome://settings", 5),
    ];
    const groups = findDuplicates(entries);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.norm).toBe("chrome://settings");
    expect(groups[0]!.keep.id).toBe("d");
    expect(groups[0]!.remove.map((r) => r.id)).toEqual(["f"]);
  });

  it("never groups a non-http(s) URL with a differing http one", () => {
    expect(findDuplicates([e("a", "ftp://x.de/a", 1), e("b", "https://x.de/a", 2)])).toEqual([]);
  });
});
