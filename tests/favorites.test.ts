import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyFavoriteOps,
  decodeFavorites,
  dedupeFavoriteOps,
  encodeFavorites,
  FAVORITES_TITLE,
  MAX_FAVORITE_OPS,
  parseFavoriteOpsMessage,
  readFavorites,
  updateFavorites,
} from "../src/lib/favorites";
import { withLock } from "../src/lib/locks";
import {
  acquireLock,
  decodeSettings,
  encodeSettings,
  findSettingsBookmark,
  readSettingsStrict,
  releaseLock,
  SETTINGS_FOLDER,
  SETTINGS_TITLE,
  updateSettings,
  writeSettings,
} from "../src/lib/settings";
import type { Settings } from "../src/lib/types";
import { createFakeBookmarks } from "./fake-bookmarks";

describe("applyFavoriteOps", () => {
  it("applies in order; the later op for a norm wins", () => {
    expect(applyFavoriteOps(["a"], [{ norm: "b", on: true }, { norm: "a", on: false }, { norm: "b", on: true }])).toEqual(["b"]);
  });
  it("star then unstar the same norm leaves it absent", () => {
    expect(applyFavoriteOps([], [{ norm: "a", on: true }, { norm: "a", on: false }])).toEqual([]);
  });
  it("keeps existing order, appends new, no duplicates", () => {
    expect(applyFavoriteOps(["x", "y"], [{ norm: "z", on: true }, { norm: "x", on: true }, { norm: "n", on: true }])).toEqual(["x", "y", "z", "n"]);
  });
  it("does not mutate its input", () => {
    const cur = ["a"];
    applyFavoriteOps(cur, [{ norm: "a", on: false }]);
    expect(cur).toEqual(["a"]);
  });
});

type N = chrome.bookmarks.BookmarkTreeNode;
type Fake = ReturnType<typeof createFakeBookmarks>;
const allNodes = async (api: Fake): Promise<N[]> => {
  const out: N[] = [];
  const walk = (n: N): void => {
    out.push(n);
    n.children?.forEach(walk);
  };
  (await api.getTree()).forEach(walk);
  return out;
};
const favBookmarks = async (api: Fake) => (await allNodes(api)).filter((n) => n.title === FAVORITES_TITLE);
const writeCount = (api: Fake) => api.calls.filter((c) => c.method === "update" || c.method === "create").length;
const settingsBase: Settings = {
  version: 1,
  categories: [{ name: "KI", description: "d" }],
  keepInBar: ["k"],
  autoThreshold: 0.7,
  lock: { device: "dev", since: 123 },
};

describe("favorites bookmark", () => {
  it("encodes and decodes; anything malformed is undefined", () => {
    expect(decodeFavorites(encodeFavorites(["a", "b", "a"], 5))).toEqual(["a", "b"]);
    expect(decodeFavorites("data:application/json;base64,e30")).toBeUndefined();
    expect(decodeFavorites("https://x.example/")).toBeUndefined();
    expect(decodeFavorites("data:application/json;base64,%%%")).toBeUndefined();
  });

  it("creates its own bookmark in .bookmark5 and never creates the settings bookmark", async () => {
    const api = createFakeBookmarks();
    expect(await updateFavorites(api, [{ norm: "n1", on: true }], 5)).toEqual(["n1"]);
    const favs = await favBookmarks(api);
    expect(favs).toHaveLength(1);
    const folder = (await allNodes(api)).find((n) => n.id === favs[0]!.parentId)!;
    expect(folder.title).toBe(SETTINGS_FOLDER);
    expect(folder.parentId).toBe("2");
    expect(await findSettingsBookmark(api)).toBeUndefined();
    expect(await readFavorites(api)).toEqual(["n1"]);
  });

  it("leaves the settings bookmark untouched and uses its folder", async () => {
    const api = createFakeBookmarks();
    await writeSettings(api, settingsBase, 1);
    const before = (await findSettingsBookmark(api))!;
    await updateFavorites(api, [{ norm: "a", on: true }], 2);
    await updateFavorites(api, [{ norm: "b", on: true }], 3);
    const after = (await findSettingsBookmark(api))!;
    expect(after.id).toBe(before.id);
    expect(after.url).toBe(before.url);
    expect((await favBookmarks(api))[0]!.parentId).toBe(before.parentId);
    expect(api.calls.filter((c) => c.method === "update").every((c) => c.args[0] !== before.id)).toBe(true);
    expect(await readSettingsStrict(api)).toEqual({ ...settingsBase, updatedAt: 1 });
  });

  it("the settings candidate picker ignores the favorites bookmark", async () => {
    const api = createFakeBookmarks();
    await updateFavorites(api, [{ norm: "a", on: true }], 9);
    expect(await findSettingsBookmark(api)).toBeUndefined();
    expect(await readSettingsStrict(api)).toEqual({ version: 1, categories: [], keepInBar: [], autoThreshold: 0.5 });
    await writeSettings(api, settingsBase, 1);
    expect((await findSettingsBookmark(api))?.title).toBe(SETTINGS_TITLE);
    expect((await readSettingsStrict(api)).categories).toEqual(settingsBase.categories);
    expect(await favBookmarks(api)).toHaveLength(1);
  });

  it("reads the union of all candidates (Sync duplicates, several .bookmark5 folders)", async () => {
    const api = createFakeBookmarks();
    const f1 = await api.create({ parentId: "2", title: SETTINGS_FOLDER });
    const f2 = await api.create({ parentId: "2", title: SETTINGS_FOLDER });
    await api.create({ parentId: f1.id, title: FAVORITES_TITLE, url: encodeFavorites(["a", "b"], 1) });
    await api.create({ parentId: f2.id, title: FAVORITES_TITLE, url: encodeFavorites(["b", "c"], 2) });
    await api.create({ parentId: f2.id, title: FAVORITES_TITLE, url: "data:application/json;base64,broken" });
    expect(await readFavorites(api)).toEqual(["a", "b", "c"]);
  });

  it("writes the result into every candidate, so an unstar sticks with two candidates", async () => {
    const api = createFakeBookmarks();
    const f1 = await api.create({ parentId: "2", title: SETTINGS_FOLDER });
    const f2 = await api.create({ parentId: "2", title: SETTINGS_FOLDER });
    await api.create({ parentId: f1.id, title: FAVORITES_TITLE, url: encodeFavorites(["a", "b"], 1) });
    await api.create({ parentId: f2.id, title: FAVORITES_TITLE, url: encodeFavorites(["a", "c"], 2) });
    expect(await updateFavorites(api, [{ norm: "a", on: false }], 3)).toEqual(["b", "c"]);
    const favs = await favBookmarks(api);
    expect(favs).toHaveLength(2); // never deletes a candidate
    for (const f of favs) expect(decodeFavorites(f.url!)).toEqual(["b", "c"]);
    expect(await readFavorites(api)).toEqual(["b", "c"]);
  });

  it("migrates settings.favorites once; afterwards an unstar of a migrated favorite sticks", async () => {
    const api = createFakeBookmarks();
    await writeSettings(api, { ...settingsBase, favorites: ["old1", "old2"] }, 1);
    const settingsUrl = (await findSettingsBookmark(api))!.url;
    expect(await readFavorites(api)).toEqual(["old1", "old2"]);
    expect(await updateFavorites(api, [{ norm: "old1", on: false }], 2)).toEqual(["old2"]);
    expect(await readFavorites(api)).toEqual(["old2"]);
    expect((await findSettingsBookmark(api))!.url).toBe(settingsUrl); // the old field is never written
  });

  it("an undecodable candidate alone: a star creates a new bookmark beside it and leaves it byte-identical", async () => {
    const api = createFakeBookmarks();
    const folder = await api.create({ parentId: "2", title: SETTINGS_FOLDER });
    const v2 = "data:application/json;base64," + btoa(JSON.stringify({ version: 2, favorites: ["x"] }));
    const corrupt = await api.create({ parentId: folder.id, title: FAVORITES_TITLE, url: v2 });
    expect(await readFavorites(api)).toEqual([]);
    expect(await updateFavorites(api, [{ norm: "a", on: true }], 2)).toEqual(["a"]);
    const favs = await favBookmarks(api);
    expect(favs).toHaveLength(2);
    expect(favs.find((f) => f.id === corrupt.id)?.url).toBe(v2);
    const created = favs.find((f) => f.id !== corrupt.id)!;
    expect(created.parentId).toBe(folder.id);
    expect(decodeFavorites(created.url!)).toEqual(["a"]);
    expect(api.calls.some((c) => c.method === "update" && c.args[0] === corrupt.id)).toBe(false);
    expect(await readFavorites(api)).toEqual(["a"]);
  });

  it("an undecodable and a valid candidate: only the valid one is written", async () => {
    const api = createFakeBookmarks();
    const folder = await api.create({ parentId: "2", title: SETTINGS_FOLDER });
    const corrupt = await api.create({ parentId: folder.id, title: FAVORITES_TITLE, url: "data:application/json;base64,broken" });
    const valid = await api.create({ parentId: folder.id, title: FAVORITES_TITLE, url: encodeFavorites(["a"], 1) });
    expect(await updateFavorites(api, [{ norm: "b", on: true }], 2)).toEqual(["a", "b"]);
    const updated = api.calls.filter((c) => c.method === "update").map((c) => c.args[0]);
    expect(updated).toEqual([valid.id]);
    const favs = await favBookmarks(api);
    expect(favs).toHaveLength(2);
    expect(favs.find((f) => f.id === corrupt.id)?.url).toBe("data:application/json;base64,broken");
  });

  it("never prunes: stale norms stay", async () => {
    const api = createFakeBookmarks();
    await updateFavorites(api, [{ norm: "gone", on: true }, { norm: "a", on: true }], 1);
    expect(await updateFavorites(api, [], 2)).toEqual(["gone", "a"]);
  });

  it("rejects on an API error and writes nothing", async () => {
    const api = createFakeBookmarks();
    await updateFavorites(api, [{ norm: "a", on: true }], 1);
    const before = (await favBookmarks(api))[0]!.url;
    const real = api.getTree.bind(api);
    let fail = true;
    api.getTree = () => {
      if (fail) {
        fail = false;
        return Promise.reject(new Error("transient"));
      }
      return real();
    };
    const writesBefore = writeCount(api);
    await expect(updateFavorites(api, [{ norm: "b", on: true }], 2)).rejects.toThrow("transient");
    expect(writeCount(api)).toBe(writesBefore);
    expect((await favBookmarks(api))[0]!.url).toBe(before);
    fail = true;
    await expect(readFavorites(api)).rejects.toThrow("transient");
    // the caller retries with the same ops
    expect(await updateFavorites(api, [{ norm: "b", on: true }], 3)).toEqual(["a", "b"]);
  });
});

describe("dedupeFavoriteOps", () => {
  it("keeps one op per norm, the last one wins, with the same result as all ops", () => {
    const ops = [
      { norm: "a", on: true },
      { norm: "b", on: true },
      { norm: "a", on: false },
      { norm: "c", on: true },
      { norm: "b", on: true },
    ];
    expect(dedupeFavoriteOps(ops)).toEqual([
      { norm: "a", on: false },
      { norm: "c", on: true },
      { norm: "b", on: true },
    ]);
    expect(applyFavoriteOps(["a", "x"], dedupeFavoriteOps(ops)).sort()).toEqual(applyFavoriteOps(["a", "x"], ops).sort());
  });
});

describe("parseFavoriteOpsMessage", () => {
  it("accepts a well-formed message", () => {
    expect(parseFavoriteOpsMessage({ type: "b5-fav-ops", ops: [{ norm: "a", on: true, extra: 1 }] })).toEqual([
      { norm: "a", on: true },
    ]);
    const op = { norm: "a", on: false };
    expect(parseFavoriteOpsMessage({ type: "b5-fav-ops", ops: Array.from({ length: MAX_FAVORITE_OPS }, () => op) })).toHaveLength(
      MAX_FAVORITE_OPS,
    );
  });
  it("rejects anything else", () => {
    const op = { norm: "a", on: false };
    for (const bad of [
      null,
      "b5-fav-ops",
      { type: "other", ops: [op] },
      { type: "b5-fav-ops" },
      { type: "b5-fav-ops", ops: [] },
      { type: "b5-fav-ops", ops: "x" },
      { type: "b5-fav-ops", ops: [op, null] },
      { type: "b5-fav-ops", ops: [{ norm: 1, on: true }] },
      { type: "b5-fav-ops", ops: [{ norm: "", on: true }] },
      { type: "b5-fav-ops", ops: [{ norm: "a", on: "yes" }] },
      { type: "b5-fav-ops", ops: Array.from({ length: MAX_FAVORITE_OPS + 1 }, () => op) },
    ]) {
      expect(parseFavoriteOpsMessage(bad)).toBeNull();
    }
  });
});

describe("locks", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("withLock runs the function directly without navigator.locks", async () => {
    vi.stubGlobal("navigator", {});
    expect(await withLock("x", async () => 7)).toBe(7);
  });

  it("favorites and settings read-modify-writes take their named locks", async () => {
    const names: string[] = [];
    vi.stubGlobal("navigator", {
      locks: {
        request: (name: string, fn: () => Promise<unknown>) => {
          names.push(name);
          return fn();
        },
      },
    });
    const api = createFakeBookmarks();
    await updateFavorites(api, [{ norm: "a", on: true }], 1);
    expect(await acquireLock(api, "dev", 1)).toBe(true);
    await releaseLock(api, "dev");
    await updateSettings(api, (s) => ({ ...s, autoThreshold: 0.6 }));
    expect(names).toEqual(["b5-favorites", "b5-settings", "b5-settings", "b5-settings"]);
    const s = await readSettingsStrict(api);
    expect(s.autoThreshold).toBe(0.6);
    expect(s.lock).toBeUndefined();
  });

  it("updateSettings drops the legacy favorites field once a favorites bookmark exists", async () => {
    const api = createFakeBookmarks();
    await writeSettings(api, { ...settingsBase, favorites: ["old"] }, 1);
    await updateSettings(api, (s) => ({ ...s, autoThreshold: 0.6 }));
    expect((await readSettingsStrict(api)).favorites).toEqual(["old"]); // no favorites bookmark yet: kept for migration
    await updateFavorites(api, [{ norm: "old", on: false }], 2);
    await updateSettings(api, (s) => ({ ...s, autoThreshold: 0.65 }));
    const s = await readSettingsStrict(api);
    expect(s.favorites).toBeUndefined();
    expect(s.autoThreshold).toBe(0.65);
    expect(s.categories).toEqual(settingsBase.categories);
    expect(await readFavorites(api)).toEqual([]);
  });

  it("updateSettings writes nothing when the change returns null", async () => {
    const api = createFakeBookmarks();
    expect(await updateSettings(api, () => null)).toBeNull();
    expect(await findSettingsBookmark(api)).toBeUndefined();
  });
});

describe("favorites in settings encoding", () => {
  it("round-trips (kept decodable for the migration)", () => {
    const s: Settings = { version: 1, categories: [], keepInBar: [], autoThreshold: 0.5, favorites: ["a"] };
    expect(decodeSettings(encodeSettings(s))).toEqual(s);
  });
});
