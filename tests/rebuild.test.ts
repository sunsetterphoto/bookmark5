import { describe, expect, it } from "vitest";
import { applyRebuildPlan, buildRebuildPlan, inboxMoveStats, rebuildEntries, SKIP, type RebuildOp } from "../src/lib/rebuild";
import { SETTINGS_FOLDER, SETTINGS_TITLE } from "../src/lib/settings";
import { flattenTree } from "../src/lib/tree";
import type { Assignment } from "../src/lib/types";
import { normalizeUrl } from "../src/lib/url";
import { createFakeBookmarks, type FakeBookmarks } from "./fake-bookmarks";

type N = chrome.bookmarks.BookmarkTreeNode;

const assignment = (): Assignment => ({
  version: 1,
  categories: [
    { name: "KI", description: "" },
    { name: "Entwicklung & Code", description: "" },
    { name: "News", description: "" },
    { name: "Eigene Projekte", description: "", children: [{ name: "Website" }] },
  ],
  items: {
    [normalizeUrl("https://claude.ai/")]: { path: "KI", confidence: 0.9 },
    [normalizeUrl("https://openai.com/")]: { path: "Entwicklung & Code", confidence: 0.5 },
    [normalizeUrl("https://heise.de/")]: { path: "News", confidence: 0.99 },
    [normalizeUrl("https://github.com/x/site")]: { path: "Eigene Projekte/Website", confidence: 0.7 },
    [normalizeUrl("https://mobile.example/")]: { path: "KI", confidence: 0.8 },
    [normalizeUrl("https://example.org/")]: { path: "Eigene Projekte", confidence: 0.8 },
  },
  keepInBar: [normalizeUrl("https://example.org/")],
});

interface Fixture {
  api: FakeBookmarks;
  id: Record<string, string>;
}

async function fixture(): Promise<Fixture> {
  const api = createFakeBookmarks();
  const id: Record<string, string> = {};
  const folder = async (key: string, parentId: string, title: string) =>
    (id[key] = (await api.create({ parentId, title })).id);
  const link = async (key: string, parentId: string, url: string) =>
    (id[key] = (await api.create({ parentId, title: key, url })).id);

  await folder("KI", "1", "KI");
  await link("claude", id.KI!, "https://claude.ai/");
  await link("openai", id.KI!, "https://openai.com/");
  await folder("Alt", "1", "Alt");
  await folder("Tief", id.Alt!, "Tief");
  await link("heise", id.Tief!, "https://heise.de/");
  await folder("Leer", "1", "Leer");
  await link("site", "1", "https://example.org/");
  await link("github", "1", "https://github.com/x/site");
  await link("unknown", "2", "https://unknown.example/");
  await link("claudeDupe", "2", "https://www.claude.ai/");
  await folder("settings", "2", SETTINGS_FOLDER);
  await link("settingsBm", id.settings!, "data:application/json;base64,e30");
  await link("mobile", "3", "https://mobile.example/");
  return { api, id };
}

const plan = async (api: FakeBookmarks, a = assignment(), dupes = new Set<string>()) =>
  buildRebuildPlan(await api.getTree(), a, dupes);

const ofKind = <K extends RebuildOp["kind"]>(ops: RebuildOp[], kind: K) =>
  ops.filter((o): o is Extract<RebuildOp, { kind: K }> => o.kind === kind);

const childTitles = async (api: FakeBookmarks, parentId: string) => (await api.getChildren(parentId)).map((n) => n.title);

const parentOf = async (api: FakeBookmarks, nodeId: string): Promise<string | undefined> => {
  const find = (ns: N[]): N | undefined => {
    for (const n of ns) {
      if (n.id === nodeId) return n;
      const hit = find(n.children ?? []);
      if (hit) return hit;
    }
    return undefined;
  };
  return find(await api.getTree())?.parentId;
};

const barFolder = async (api: FakeBookmarks, title: string) =>
  (await api.getChildren("1")).find((n) => n.url === undefined && n.title === title)!.id;

describe("buildRebuildPlan", () => {
  it("creates missing category folders, reuses existing ones and always ensures Eingang", async () => {
    const { api } = await fixture();
    const ops = await plan(api);
    expect(ofKind(ops, "createFolder")).toEqual([
      { kind: "createFolder", key: "cat:Entwicklung & Code", title: "Entwicklung & Code", parentKey: "bar" },
      { kind: "createFolder", key: "cat:News", title: "News", parentKey: "bar" },
      { kind: "createFolder", key: "cat:Eigene Projekte", title: "Eigene Projekte", parentKey: "bar" },
      { kind: "createFolder", key: "cat:Eigene Projekte/Website", title: "Website", parentKey: "cat:Eigene Projekte" },
      { kind: "createFolder", key: "cat:Eingang", title: "Eingang", parentKey: "bar" },
    ]);
  });

  it("moves assigned, unassigned (→ Eingang) and mobile bookmarks; keeps keepInBar and in-place ones", async () => {
    const { api, id } = await fixture();
    const ops = await plan(api);
    expect(ofKind(ops, "move")).toEqual([
      { kind: "move", id: id.openai, parentKey: "cat:Entwicklung & Code" },
      { kind: "move", id: id.heise, parentKey: "cat:News" },
      { kind: "move", id: id.github, parentKey: "cat:Eigene Projekte/Website" },
      { kind: "move", id: id.unknown, parentKey: "cat:Eingang" },
      { kind: "move", id: id.claudeDupe, parentKey: "cat:KI" },
      { kind: "move", id: id.mobile, parentKey: "cat:KI" },
    ]);
  });

  it("removes only confirmed duplicates and does not move them", async () => {
    const { api, id } = await fixture();
    const ops = await plan(api, assignment(), new Set([id.claudeDupe!]));
    expect(ofKind(ops, "remove")).toEqual([{ kind: "remove", id: id.claudeDupe }]);
    expect(ofKind(ops, "move").map((o) => o.id)).not.toContain(id.claudeDupe);
  });

  it("never removes every copy of a URL, even if all copies were confirmed", async () => {
    const { api, id } = await fixture();
    const ops = await plan(api, assignment(), new Set([id.claude!, id.claudeDupe!, id.heise!]));
    // claude (older) survives; heise has no other copy and survives too
    expect(ofKind(ops, "remove")).toEqual([{ kind: "remove", id: id.claudeDupe }]);
  });

  it("removes old folders that end up empty, deepest first, never categories, roots or .bookmark5", async () => {
    const { api, id } = await fixture();
    const ops = await plan(api);
    expect(ofKind(ops, "removeFolder")).toEqual([
      { kind: "removeFolder", id: id.Tief },
      { kind: "removeFolder", id: id.Alt },
      { kind: "removeFolder", id: id.Leer },
    ]);
    const touched = new Set(ops.map((o) => ("id" in o ? o.id : "")));
    for (const k of ["KI", "settings", "settingsBm", "claude", "site"]) expect(touched.has(id[k]!)).toBe(false);
  });

  it("orders ops createFolder → move → remove → removeFolder", async () => {
    const { api, id } = await fixture();
    const ops = await plan(api, assignment(), new Set([id.claudeDupe!]));
    const rank = { createFolder: 0, move: 1, remove: 2, removeFolder: 3 };
    const ranks = ops.map((o) => rank[o.kind]);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
  });

  it("moves a keepInBar bookmark from a folder to the bar root", async () => {
    const { api, id } = await fixture();
    const a = assignment();
    a.keepInBar = [normalizeUrl("https://heise.de/")];
    const ops = await plan(api, a);
    expect(ofKind(ops, "move")).toContainEqual({ kind: "move", id: id.heise, parentKey: "bar" });
  });

  it("falls back to the parent category or Eingang for paths that are not categories", async () => {
    const { api, id } = await fixture();
    const a = assignment();
    a.items[normalizeUrl("https://heise.de/")] = { path: "News/Gone", confidence: 1 };
    a.items[normalizeUrl("https://openai.com/")] = { path: "Deleted", confidence: 1 };
    const moves = ofKind(await plan(api, a), "move");
    expect(moves).toContainEqual({ kind: "move", id: id.heise, parentKey: "cat:News" });
    expect(moves).toContainEqual({ kind: "move", id: id.openai, parentKey: "cat:Eingang" });
  });

  it("reuses an existing child folder inside an existing category folder", async () => {
    const { api, id } = await fixture();
    const ep = await api.create({ parentId: "1", title: "Eigene Projekte" });
    const sub = await api.create({ parentId: ep.id, title: "Website" });
    const ops = await plan(api);
    expect(ofKind(ops, "createFolder").map((o) => o.key)).not.toContain("cat:Eigene Projekte/Website");
    expect(ofKind(ops, "move")).toContainEqual({ kind: "move", id: id.github, parentKey: "cat:Eigene Projekte/Website" });
    expect(ofKind(ops, "removeFolder").map((o) => o.id)).not.toContain(sub.id);
  });
});

describe("applyRebuildPlan", () => {
  it("applies the plan; re-planning on the result yields no ops (idempotent)", async () => {
    const { api, id } = await fixture();
    const before = flattenTree(await api.getTree()).length;
    const ops = await plan(api, assignment(), new Set([id.claudeDupe!]));
    const progress: [number, number][] = [];
    const res = await applyRebuildPlan(ops, api, (d, t) => progress.push([d, t]));
    expect(res.skipped).toEqual([]);
    expect(res.applied).toBe(ops.length);
    expect(progress.at(-1)).toEqual([ops.length, ops.length]);

    expect(await childTitles(api, "1")).toEqual([
      "KI",
      "site",
      "Entwicklung & Code",
      "News",
      "Eigene Projekte",
      "Eingang",
    ]);
    expect(await childTitles(api, await barFolder(api, "KI"))).toEqual(["claude", "mobile"]);
    expect(await childTitles(api, "3")).toEqual([]);
    expect(await childTitles(api, "2")).toEqual([SETTINGS_FOLDER]);
    expect(await parentOf(api, id.github!)).toBe(
      (await api.getChildren(await barFolder(api, "Eigene Projekte")))[0]!.id,
    );
    expect(flattenTree(await api.getTree()).length).toBe(before - 1);
    expect(await parentOf(api, id.settingsBm!)).toBe(id.settings);

    expect(await plan(api)).toEqual([]);
  });

  it("only moves, creates and removes through the API (no update, never index)", async () => {
    const { api, id } = await fixture();
    const ops = await plan(api, assignment(), new Set([id.claudeDupe!]));
    api.calls.length = 0;
    await applyRebuildPlan(ops, api, () => {});
    expect(api.calls.filter((c) => c.method === "update")).toEqual([]);
    for (const c of api.calls.filter((x) => x.method === "move")) expect(c.args[1]).not.toHaveProperty("index");
    const removed = api.calls.filter((c) => c.method === "remove").map((c) => c.args[0]);
    expect(removed.sort()).toEqual([id.claudeDupe, id.Tief, id.Alt, id.Leer].sort());
  });

  it("skips an op whose node was deleted between plan and apply, and applies the rest", async () => {
    const { api, id } = await fixture();
    const ops = await plan(api);
    await api.remove(id.heise!);
    const res = await applyRebuildPlan(ops, api, () => {});
    expect(res.skipped).toHaveLength(1);
    expect(res.skipped[0]!.op).toEqual({ kind: "move", id: id.heise, parentKey: "cat:News" });
    expect(res.skipped[0]!.reason).toBe(SKIP.missing);
    expect(res.applied).toBe(ops.length - 1);
    expect(await parentOf(api, id.unknown!)).toBe(await barFolder(api, "Eingang"));
  });

  it("skips a move whose bookmark already sits at its target (moved meanwhile)", async () => {
    const { api, id } = await fixture();
    const ops = await plan(api);
    const created = await applyRebuildPlan(ofKind(ops, "createFolder"), api, () => {});
    expect(created.applied).toBe(5);
    await api.move(id.heise!, { parentId: await barFolder(api, "News") });
    api.calls.length = 0;
    const res = await applyRebuildPlan(ops.filter((o) => o.kind !== "createFolder"), api, () => {});
    expect(res.skipped).toEqual([{ op: { kind: "move", id: id.heise, parentKey: "cat:News" }, reason: SKIP.atTarget }]);
    expect(api.calls.filter((c) => c.method === "move" && c.args[0] === id.heise)).toEqual([]);
  });

  it("skips removeFolder if the folder got a new child meanwhile", async () => {
    const { api, id } = await fixture();
    const ops = await plan(api);
    const late = await api.create({ parentId: id.Leer!, title: "new", url: "https://new.example/" });
    const res = await applyRebuildPlan(ops, api, () => {});
    expect(res.skipped).toEqual([{ op: { kind: "removeFolder", id: id.Leer }, reason: SKIP.notEmpty }]);
    expect(await parentOf(api, late.id)).toBe(id.Leer);
  });

  it("reuses a category folder that appeared meanwhile (e.g. via Sync)", async () => {
    const { api, id } = await fixture();
    const ops = await plan(api);
    const synced = await api.create({ parentId: "1", title: "News" });
    const res = await applyRebuildPlan(ops, api, () => {});
    expect(res.skipped).toEqual([
      { op: { kind: "createFolder", key: "cat:News", title: "News", parentKey: "bar" }, reason: SKIP.exists },
    ]);
    expect(await parentOf(api, id.heise!)).toBe(synced.id);
    expect((await childTitles(api, "1")).filter((t) => t === "News")).toHaveLength(1);
  });

  it("skips removing a duplicate whose other copy vanished meanwhile", async () => {
    const { api, id } = await fixture();
    const ops = await plan(api, assignment(), new Set([id.claudeDupe!]));
    await api.remove(id.claude!);
    const res = await applyRebuildPlan(ops, api, () => {});
    expect(res.skipped).toEqual([{ op: { kind: "remove", id: id.claudeDupe }, reason: SKIP.lastCopy }]);
    expect(await parentOf(api, id.claudeDupe!)).toBe("2");
  });

  it("skips removal ops that point at a folder or a root, and moves into a missing target", async () => {
    const { api, id } = await fixture();
    const ops: RebuildOp[] = [
      { kind: "remove", id: id.Leer! },
      { kind: "removeFolder", id: "2" },
      { kind: "removeFolder", id: id.claude! },
      { kind: "move", id: id.heise!, parentKey: "cat:Nowhere" },
    ];
    const res = await applyRebuildPlan(ops, api, () => {});
    expect(res.applied).toBe(0);
    expect(res.skipped.map((s) => s.reason)).toEqual([SKIP.notBookmark, SKIP.root, SKIP.notFolder, SKIP.noTarget]);
    expect(flattenTree(await api.getTree())).toHaveLength(9);
  });
});

describe("rebuildEntries", () => {
  it("lists all bookmarks except the settings folder", async () => {
    const { api } = await fixture();
    const titles = rebuildEntries(await api.getTree()).map((e) => e.title);
    expect(titles).toHaveLength(8);
    expect(titles).not.toContain("settingsBm");
    expect(titles).not.toContain(SETTINGS_TITLE);
  });
});

describe("fake bookmarks fidelity", () => {
  it("rejects moving a folder into itself or a descendant, moving roots and creating under the invisible root", async () => {
    const { api, id } = await fixture();
    await expect(api.move(id.Alt!, { parentId: id.Alt! })).rejects.toThrow();
    await expect(api.move(id.Alt!, { parentId: id.Tief! })).rejects.toThrow();
    await expect(api.move("1", { parentId: "2" })).rejects.toThrow();
    await expect(api.create({ parentId: "0", title: "x" })).rejects.toThrow();
  });

  it("getChildren returns shallow nodes", async () => {
    const { api } = await fixture();
    for (const n of await api.getChildren("1")) expect(n.children).toBeUndefined();
  });
});

describe("inboxMoveStats", () => {
  const move = (id: string, parentKey: string): RebuildOp => ({ kind: "move", id, parentKey });

  it("counts moves into Eingang and requires a confirmation above 80 %", () => {
    const ops: RebuildOp[] = [
      { kind: "createFolder", key: "cat:Eingang", title: "Eingang", parentKey: "bar" },
      ...["a", "b", "c", "d"].map((id) => move(id, "cat:Eingang")),
      move("e", "cat:KI"),
      { kind: "removeFolder", id: "f" },
    ];
    expect(inboxMoveStats(ops)).toEqual({ inbox: 4, moves: 5, needsConfirm: false }); // exactly 80 %
    expect(inboxMoveStats([...ops, move("g", "cat:Eingang")])).toEqual({ inbox: 5, moves: 6, needsConfirm: true });
    expect(inboxMoveStats([move("x", "bar")])).toEqual({ inbox: 0, moves: 1, needsConfirm: false });
    expect(inboxMoveStats([])).toEqual({ inbox: 0, moves: 0, needsConfirm: false });
  });

  it("matches the plan's Eingang target for unassigned bookmarks", async () => {
    const api = createFakeBookmarks();
    await api.create({ parentId: "2", title: "x", url: "https://example.org/x" });
    const plan = buildRebuildPlan(await api.getTree(), { version: 1, categories: [], items: {} }, new Set());
    expect(inboxMoveStats(plan)).toEqual({ inbox: 1, moves: 1, needsConfirm: true });
  });
});
