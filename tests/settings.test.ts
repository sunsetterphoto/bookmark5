import { describe, expect, it } from "vitest";
import {
  acquireLock,
  decodeSettings,
  DEFAULT_SETTINGS,
  encodeSettings,
  findSettingsBookmark,
  getDeviceId,
  getDeviceLabel,
  isLocked,
  LOCK_TTL_MS,
  readSettings,
  readSettingsStrict,
  releaseLock,
  SETTINGS_FOLDER,
  SETTINGS_TITLE,
  writeSettings,
} from "../src/lib/settings";
import type { Settings } from "../src/lib/types";
import { createFakeBookmarks } from "./fake-bookmarks";

const sample = (): Settings => ({
  version: 1,
  categories: [
    { name: "KI", description: "Künstliche Intelligenz – Tools & Modelle 🤖" },
    { name: "Eigene Projekte", description: "", children: [{ name: "Website" }] },
  ],
  keepInBar: ["https://claude.ai"],
  autoThreshold: 0.65,
});

/** settings as read back, without the write timestamp */
const plain = ({ updatedAt: _u, ...rest }: Settings): Settings => rest;

const otherChildren = async (api: ReturnType<typeof createFakeBookmarks>) => api.getChildren("2");

describe("encode/decode", () => {
  it("round-trips UTF-8 content through a base64url data: URL", () => {
    const url = encodeSettings(sample());
    expect(url.startsWith("data:application/json;base64,")).toBe(true);
    expect(url.slice("data:application/json;base64,".length)).toMatch(/^[A-Za-z0-9_-]*$/);
    expect(decodeSettings(url)).toEqual(sample());
  });

  it("returns undefined for corrupt base64, bad JSON or a wrong shape", () => {
    expect(decodeSettings("data:application/json;base64,%%%not-base64")).toBeUndefined();
    expect(decodeSettings("data:application/json;base64," + btoa("{not json"))).toBeUndefined();
    expect(decodeSettings("data:application/json;base64," + btoa(JSON.stringify({ version: 2 })))).toBeUndefined();
    expect(decodeSettings("https://example.org/")).toBeUndefined();
  });
});

describe("favorites field", () => {
  const enc = (o: unknown) => "data:application/json;base64," + btoa(JSON.stringify(o));
  it("is undefined when missing and leaves other fields intact", () => {
    const s = decodeSettings(enc({ version: 1, categories: [], keepInBar: ["k"], autoThreshold: 0.6 }));
    expect(s).toBeDefined();
    expect(s?.favorites).toBeUndefined();
    expect(s?.keepInBar).toEqual(["k"]);
    expect(s?.autoThreshold).toBe(0.6);
  });
  it("keeps only unique strings", () => {
    expect(decodeSettings(enc({ version: 1, categories: [], favorites: [1, "a", "a", null] }))?.favorites).toEqual(["a"]);
  });
  it("is undefined when not an array", () => {
    expect(decodeSettings(enc({ version: 1, categories: [], favorites: "a" }))?.favorites).toBeUndefined();
  });
});

describe("readSettings / writeSettings", () => {
  it("returns defaults when the bookmark is missing, then writeSettings creates folder + bookmark", async () => {
    const api = createFakeBookmarks();
    expect(await readSettings(api)).toEqual(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS).toEqual({ version: 1, categories: [], keepInBar: [], autoThreshold: 0.5 });

    await writeSettings(api, sample());
    const folders = (await otherChildren(api)).filter((n) => n.title === SETTINGS_FOLDER);
    expect(folders).toHaveLength(1);
    const inside = await api.getChildren(folders[0]!.id);
    expect(inside.map((n) => n.title)).toEqual([SETTINGS_TITLE]);
    expect(plain(await readSettings(api))).toEqual(sample());
  });

  it("updates the existing bookmark instead of creating another one", async () => {
    const api = createFakeBookmarks();
    await writeSettings(api, sample());
    await writeSettings(api, { ...sample(), autoThreshold: 0.9 });
    expect(api.calls.filter((c) => c.method === "create")).toHaveLength(2); // folder + bookmark
    expect(api.calls.filter((c) => c.method === "update")).toHaveLength(1);
    expect((await readSettings(api)).autoThreshold).toBe(0.9);
  });

  it("falls back to defaults on corrupt content and repairs it on the next write", async () => {
    const api = createFakeBookmarks();
    const folder = await api.create({ parentId: "2", title: SETTINGS_FOLDER });
    const bm = await api.create({ parentId: folder.id, title: SETTINGS_TITLE, url: "data:application/json;base64,@@@" });
    expect(await readSettings(api)).toEqual(DEFAULT_SETTINGS);
    await writeSettings(api, sample());
    expect((await findSettingsBookmark(api))?.id).toBe(bm.id);
    expect(plain(await readSettings(api))).toEqual(sample());
  });

  it("fills missing optional fields with defaults and drops a malformed lock", async () => {
    const api = createFakeBookmarks();
    const folder = await api.create({ parentId: "2", title: SETTINGS_FOLDER });
    const raw = { version: 1, categories: [{ name: "KI" }], lock: { device: 5 } };
    const b64 = btoa(JSON.stringify(raw)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    await api.create({ parentId: folder.id, title: SETTINGS_TITLE, url: "data:application/json;base64," + b64 });
    expect(await readSettings(api)).toEqual({
      version: 1,
      categories: [{ name: "KI", description: "" }],
      keepInBar: [],
      autoThreshold: 0.5,
    });
  });
});

describe("several settings bookmarks (Sync from a lagging device)", () => {
  const empty = (): Settings => ({ ...structuredClone(DEFAULT_SETTINGS), updatedAt: 9_000 });
  const add = async (api: ReturnType<typeof createFakeBookmarks>, s: Settings) => {
    const folder = await api.create({ parentId: "2", title: SETTINGS_FOLDER });
    return api.create({ parentId: folder.id, title: SETTINGS_TITLE, url: encodeSettings(s) });
  };

  it.each([
    ["empty first", true],
    ["filled first", false],
  ])("prefers the candidate with categories (%s), even if the empty one is newer", async (_name, emptyFirst) => {
    const api = createFakeBookmarks();
    const filled = { ...sample(), updatedAt: 1_000 };
    let filledBm;
    if (emptyFirst) {
      await add(api, empty());
      filledBm = await add(api, filled);
    } else {
      filledBm = await add(api, filled);
      await add(api, empty());
    }
    expect((await findSettingsBookmark(api))?.id).toBe(filledBm.id);
    expect(await readSettingsStrict(api)).toEqual(filled);
  });

  it("prefers the newer updatedAt between two filled candidates", async () => {
    const api = createFakeBookmarks();
    await add(api, { ...sample(), updatedAt: 2_000 });
    const newer = await add(api, { ...sample(), autoThreshold: 0.8, updatedAt: 3_000 });
    await add(api, { ...sample(), autoThreshold: 0.4 }); // no updatedAt: oldest
    expect((await findSettingsBookmark(api))?.id).toBe(newer.id);
    expect((await readSettings(api)).autoThreshold).toBe(0.8);
  });

  it("writes into the chosen candidate, stamps updatedAt and never deletes the others", async () => {
    const api = createFakeBookmarks();
    const emptyBm = await add(api, empty());
    const filledBm = await add(api, { ...sample(), updatedAt: 1_000 });
    api.calls.length = 0;
    await acquireLock(api, "dev-a", 5_000);
    const updates = api.calls.filter((c) => c.method === "update").map((c) => c.args[0]);
    expect(updates).toEqual([filledBm.id]);
    expect(api.calls.some((c) => c.method === "create" || c.method === "remove")).toBe(false);
    const s = await readSettings(api);
    expect(s.lock?.device).toBe("dev-a");
    expect(s.categories).toEqual(sample().categories);
    expect(s.updatedAt).toBeGreaterThan(1_000);

    await writeSettings(api, { ...sample(), autoThreshold: 0.7 }, 42_000);
    expect((await readSettings(api)).updatedAt).toBe(42_000);
    const emptyNow = (await api.getTree())[0]!.children![1]!.children!.flatMap((f) => f.children ?? []).find((n) => n.id === emptyBm.id);
    expect(emptyNow && decodeSettings(emptyNow.url!)).toEqual(empty());
  });
});

describe("lock", () => {
  const T0 = 1_800_000_000_000;

  it("acquires, denies another device, allows the same device, expires after 30 min", async () => {
    const api = createFakeBookmarks();
    expect(await acquireLock(api, "dev-a", T0)).toBe(true);
    const s = await readSettings(api);
    expect(s.lock).toEqual({ device: "dev-a", since: T0 });
    expect(isLocked(s, T0 + LOCK_TTL_MS - 1)).toBe(true);
    expect(isLocked(s, T0 + LOCK_TTL_MS)).toBe(false);
    expect(LOCK_TTL_MS).toBe(30 * 60 * 1000);

    expect(await acquireLock(api, "dev-b", T0 + 60_000)).toBe(false);
    expect(await acquireLock(api, "dev-a", T0 + 60_000)).toBe(true);
    expect(await acquireLock(api, "dev-b", T0 + 60_000 + LOCK_TTL_MS)).toBe(true);
    expect((await readSettings(api)).lock?.device).toBe("dev-b");
  });

  it("stores the device label with the lock, so other devices can show it", async () => {
    const api = createFakeBookmarks();
    expect(await acquireLock(api, "dev-a", T0, "s1", "Laptop")).toBe(true);
    expect((await readSettings(api)).lock).toEqual({ device: "dev-a", since: T0, session: "s1", label: "Laptop" });
    expect(await acquireLock(api, "dev-a", T0, "s1", "")).toBe(true);
    expect((await readSettings(api)).lock?.label).toBeUndefined();
  });

  it("reads the device label, empty when unset or not a string", async () => {
    const data: Record<string, unknown> = {};
    const storage = { get: async (k: string) => (k in data ? { [k]: data[k] } : {}), set: async () => {} };
    expect(await getDeviceLabel(storage)).toBe("");
    data.deviceLabel = 5;
    expect(await getDeviceLabel(storage)).toBe("");
    data.deviceLabel = " Desk ";
    expect(await getDeviceLabel(storage)).toBe("Desk");
  });

  it("keeps the other settings when locking and releasing", async () => {
    const api = createFakeBookmarks();
    await writeSettings(api, sample());
    await acquireLock(api, "dev-a", T0);
    await releaseLock(api, "dev-a");
    expect(plain(await readSettings(api))).toEqual(sample());
  });

  it("does not release a lock held by another device", async () => {
    const api = createFakeBookmarks();
    await acquireLock(api, "dev-a", T0);
    await releaseLock(api, "dev-b");
    expect((await readSettings(api)).lock?.device).toBe("dev-a");
    await releaseLock(api);
    expect((await readSettings(api)).lock).toBeUndefined();
  });
});

describe("session lock", () => {
  const T0 = 1_800_000_000_000;

  it("refuses a second session of the same device until expiry; only the own session releases", async () => {
    const api = createFakeBookmarks();
    expect(await acquireLock(api, "dev-a", T0, "tab-1")).toBe(true);
    expect((await readSettings(api)).lock).toEqual({ device: "dev-a", since: T0, session: "tab-1" });
    expect(await acquireLock(api, "dev-a", T0 + 1000, "tab-2")).toBe(false);
    expect(await acquireLock(api, "dev-a", T0 + 1000)).toBe(false);
    expect(await acquireLock(api, "dev-a", T0 + 1000, "tab-1")).toBe(true);

    await releaseLock(api, "dev-a", "tab-2");
    expect((await readSettings(api)).lock?.session).toBe("tab-1");
    await releaseLock(api, "dev-a", "tab-1");
    expect((await readSettings(api)).lock).toBeUndefined();

    await acquireLock(api, "dev-a", T0, "tab-1");
    expect(await acquireLock(api, "dev-a", T0 + LOCK_TTL_MS, "tab-2")).toBe(true);
  });
});

describe("API errors", () => {
  /** fake whose getTree rejects once */
  const flaky = async () => {
    const api = createFakeBookmarks();
    await writeSettings(api, sample());
    const real = api.getTree;
    let fail = true;
    api.getTree = () => {
      if (fail) {
        fail = false;
        return Promise.reject(new Error("transient"));
      }
      return real();
    };
    return api;
  };

  it("acquireLock rethrows instead of writing defaults over the shared settings", async () => {
    const api = await flaky();
    await expect(acquireLock(api, "dev-a", 1)).rejects.toThrow("transient");
    expect(plain(await readSettings(api))).toEqual(sample());
  });

  it("releaseLock and readSettingsStrict rethrow; readSettings (display) returns defaults", async () => {
    await expect(releaseLock(await flaky())).rejects.toThrow("transient");
    await expect(readSettingsStrict(await flaky())).rejects.toThrow("transient");
    expect(await readSettings(await flaky())).toEqual(DEFAULT_SETTINGS);
  });
});

describe("getDeviceId", () => {
  it("creates a random id once and reuses it", async () => {
    const store: Record<string, unknown> = {};
    const storage = {
      get: async (k: string) => (k in store ? { [k]: store[k] } : {}),
      set: async (items: Record<string, unknown>) => void Object.assign(store, items),
    };
    const a = await getDeviceId(storage);
    expect(a).toMatch(/^[0-9a-f-]{8,}$/);
    expect(store.deviceId).toBe(a);
    expect(await getDeviceId(storage)).toBe(a);
  });
});
