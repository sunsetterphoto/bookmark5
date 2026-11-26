import { describe, expect, it } from "vitest";
import {
  addCategory,
  categoryPaths,
  deleteCategory,
  KEEP_IN_BAR,
  parseAssignment,
  renameCategory,
  setTarget,
  targetOf,
} from "../src/lib/assignment";
import type { Assignment } from "../src/lib/types";

const base = (): Assignment => ({
  version: 1,
  categories: [
    { name: "KI", description: "AI" },
    { name: "Eigene Projekte", description: "", children: [{ name: "Website" }] },
  ],
  items: {
    "https://claude.ai": { path: "KI", confidence: 0.9 },
    "https://github.com/x": { path: "Eigene Projekte/Website", confidence: 0.4 },
    "https://example.org": { path: "Eigene Projekte", confidence: 0.7 },
  },
  keepInBar: ["https://example.org"],
});

describe("parseAssignment", () => {
  it("accepts a valid file", () => {
    const r = parseAssignment(JSON.stringify(base()));
    expect(r).toEqual({ ok: true, assignment: base() });
  });

  it("reports what is wrong", () => {
    expect(parseAssignment("{")).toEqual({ ok: false, error: "json" });
    expect(parseAssignment(JSON.stringify({ ...base(), version: 2 }))).toMatchObject({ error: "version" });
    expect(parseAssignment(JSON.stringify({ ...base(), categories: "x" }))).toMatchObject({ error: "categories" });
    expect(parseAssignment(JSON.stringify({ ...base(), categories: [{ name: "" }] }))).toMatchObject({ error: "categories" });
    expect(parseAssignment(JSON.stringify({ ...base(), categories: [{ name: "A/B" }] }))).toMatchObject({ error: "categories" });
    expect(
      parseAssignment(JSON.stringify({ ...base(), categories: [{ name: "A", children: [{ name: "x/y" }] }] })),
    ).toMatchObject({ error: "categories" });
    expect(parseAssignment(JSON.stringify({ ...base(), items: [] }))).toMatchObject({ error: "items" });
    expect(parseAssignment(JSON.stringify({ ...base(), items: { u: { path: "KI", confidence: 2 } } }))).toEqual({
      ok: false,
      error: "items",
      detail: "u",
    });
    expect(parseAssignment(JSON.stringify({ ...base(), keepInBar: [1] }))).toMatchObject({ error: "keepInBar" });
  });
});

describe("assignment editing", () => {
  it("lists paths with Eingang and resolves targets", () => {
    const a = base();
    expect(categoryPaths(a)).toEqual(["KI", "Eigene Projekte", "Eigene Projekte/Website", "Eingang"]);
    expect(targetOf(a, "https://example.org")).toBe(KEEP_IN_BAR);
    expect(targetOf(a, "https://claude.ai")).toBe("KI");
    expect(targetOf(a, "https://unknown")).toBe("Eingang");
  });

  it("sets targets for several norms, keeping confidence; toggles keepInBar", () => {
    let a = setTarget(base(), ["https://claude.ai", "https://new"], "Eigene Projekte");
    expect(a.items["https://claude.ai"]).toEqual({ path: "Eigene Projekte", confidence: 0.9 });
    expect(a.items["https://new"]).toEqual({ path: "Eigene Projekte", confidence: 1 });
    a = setTarget(a, ["https://example.org"], "KI");
    expect(a.keepInBar).toEqual([]);
    a = setTarget(a, ["https://claude.ai"], KEEP_IN_BAR);
    expect(targetOf(a, "https://claude.ai")).toBe(KEEP_IN_BAR);
  });

  it("renames categories and subcategories, items follow", () => {
    let a = renameCategory(base(), "Eigene Projekte", "Projekte");
    expect(a.categories[1]!.name).toBe("Projekte");
    expect(a.items["https://github.com/x"]!.path).toBe("Projekte/Website");
    a = renameCategory(a, "Projekte/Website", "Homepage");
    expect(a.items["https://github.com/x"]!.path).toBe("Projekte/Homepage");
    expect(renameCategory(a, "KI", "Projekte")).toBe(a); // duplicate
    expect(renameCategory(a, "KI", "a/b")).toBe(a); // slash
    expect(renameCategory(a, "Eingang", "Inbox")).toBe(a);
  });

  it("adds and deletes; items of a deleted category go to Eingang, of a subcategory to its parent", () => {
    let a = addCategory(base(), "News");
    a = addCategory(a, "Heise", "News");
    expect(categoryPaths(a)).toContain("News/Heise");
    expect(addCategory(a, "KI")).toBe(a);
    a = deleteCategory(a, "Eigene Projekte/Website");
    expect(a.items["https://github.com/x"]!.path).toBe("Eigene Projekte");
    a = deleteCategory(a, "KI");
    expect(a.items["https://claude.ai"]!.path).toBe("Eingang");
    expect(a.categories.map((c) => c.name)).toEqual(["Eigene Projekte", "News"]);
  });
});
