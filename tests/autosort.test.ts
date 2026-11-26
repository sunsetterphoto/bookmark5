import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTOSORT_MIN_DELAY_MS,
  considerForAutosort,
  dropStaleSuggestions,
  createRuntimeClassifier,
  labeledEntries,
  isAutosortCandidate,
  scheduleAutosort,
  suggestionKey,
  type ConsiderDeps,
} from "../src/lib/autosort";
import type { ClassifyResult } from "../src/lib/classify/combine";
import { isOwnOp, ownOpKey, recordOwnOps } from "../src/lib/own-ops";
import { SETTINGS_FOLDER, type Settings } from "../src/lib/settings";
import { INBOX_TITLE } from "../src/lib/types";
import { normalizeUrl } from "../src/lib/url";
import { createFakeBookmarks, type FakeBookmarks } from "./fake-bookmarks";

const ROOTS = { bar: "1", other: "2", mobile: "3" };

const storageStub = () => {
  const data: Record<string, unknown> = {};
  return {
    data,
    get: async (key: string) => (key in data ? { [key]: data[key] } : {}),
    set: async (items: Record<string, unknown>) => void Object.assign(data, items),
    remove: async (keys: string | string[]) => void (Array.isArray(keys) ? keys : [keys]).forEach((k) => delete data[k]),
  };
};

const HIGH: ClassifyResult = {
  ranked: [
    { category: "KI", score: 0.8 },
    { category: "News", score: 0.15 },
    { category: "Foto", score: 0.05 },
  ],
  confidence: 0.8,
  source: "model",
};
const LOW: ClassifyResult = {
  ranked: [
    { category: "KI", score: 0.3 },
    { category: INBOX_TITLE, score: 0.28 },
    { category: "News", score: 0.25 },
    { category: "Foto", score: 0.17 },
  ],
  confidence: 0.3,
  source: "model",
};

let api: FakeBookmarks;
let kiId: string;
let settings: Settings;
let local: ReturnType<typeof storageStub>;
let session: ReturnType<typeof storageStub>;
let classify: ReturnType<typeof vi.fn<(id: string) => Promise<ClassifyResult>>>;
let deps: ConsiderDeps;

const parentOf = async (id: string): Promise<string | undefined> => {
  const find = (ns: chrome.bookmarks.BookmarkTreeNode[]): string | undefined => {
    for (const n of ns) {
      if (n.id === id) return n.parentId;
      const r = find(n.children ?? []);
      if (r !== undefined) return r;
    }
    return undefined;
  };
  return find(await api.getTree());
};

beforeEach(async () => {
  vi.useFakeTimers();
  api = createFakeBookmarks();
  kiId = (await api.create({ parentId: "1", title: "KI" })).id;
  await api.create({ parentId: "1", title: "News" });
  await api.create({ parentId: "1", title: "Foto" });
  settings = {
    version: 1,
    categories: [
      { name: "KI", description: "AI" },
      { name: "News", description: "news" },
      { name: "Foto", description: "photo" },
      { name: INBOX_TITLE, description: "unsorted" },
    ],
    keepInBar: [],
    autoThreshold: 0.5,
  };
  local = storageStub();
  session = storageStub();
  classify = vi.fn(async () => HIGH);
  deps = {
    random: () => 0.5,
    now: () => Date.now(),
    api,
    classify,
    settings: async () => settings,
    storage: local,
    recordOwnOp: (id) => recordOwnOps([id], Date.now(), session),
    isOwnOp: (id) => isOwnOp(id, Date.now(), session),
    roots: async () => ROOTS,
  };
});

afterEach(() => {
  vi.useRealTimers();
});

describe("isAutosortCandidate", () => {
  const cats = new Set(["10", "11"]);
  const none = new Set<string>();
  it("accepts bookmarks directly in the bar, other or mobile root", () => {
    for (const parentId of ["1", "2", "3"]) {
      expect(isAutosortCandidate({ id: "5", parentId, url: "https://a.de/" }, ROOTS, cats, none)).toBe(true);
    }
  });
  it("rejects folders, category folders, other folders, own ops and keepInBar links", () => {
    expect(isAutosortCandidate({ id: "5", parentId: "1" }, ROOTS, cats, none)).toBe(false);
    expect(isAutosortCandidate({ id: "5", parentId: "10", url: "https://a.de/" }, ROOTS, cats, none)).toBe(false);
    expect(isAutosortCandidate({ id: "5", parentId: "77", url: "https://a.de/" }, ROOTS, cats, none)).toBe(false);
    expect(isAutosortCandidate({ id: "5", parentId: "1", url: "https://a.de/" }, ROOTS, cats, new Set(["5"]))).toBe(false);
    expect(
      isAutosortCandidate({ id: "5", parentId: "1", url: "https://www.a.de" }, ROOTS, cats, none, new Set([normalizeUrl("https://a.de/")])),
    ).toBe(false);
  });
});

describe("scheduleAutosort", () => {
  it("moves a bookmark created in the bar root to its category after the random delay", async () => {
    const bm = await api.create({ parentId: "1", title: "Claude", url: "https://claude.ai/" });
    const p = scheduleAutosort(bm.id, deps);
    await vi.advanceTimersByTimeAsync(AUTOSORT_MIN_DELAY_MS + 0.5 * 20_000 - 1);
    expect(await parentOf(bm.id)).toBe("1");
    expect(classify).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(p).resolves.toBe("moved");
    expect(await parentOf(bm.id)).toBe(kiId);
    expect(await isOwnOp(bm.id, Date.now(), session)).toBe(true);
  });

  it("waits 5 s at least and 25 s at most", async () => {
    const bm = await api.create({ parentId: "1", title: "Claude", url: "https://claude.ai/" });
    const p = scheduleAutosort(bm.id, { ...deps, random: () => 0.9999 });
    await vi.advanceTimersByTimeAsync(24_000);
    expect(classify).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(p).resolves.toBe("moved");
  });

  it("skips when another device moved the bookmark during the wait", async () => {
    const bm = await api.create({ parentId: "1", title: "Claude", url: "https://claude.ai/" });
    const p = scheduleAutosort(bm.id, deps);
    await vi.advanceTimersByTimeAsync(1_000);
    const news = (await api.getChildren("1")).find((n) => n.title === "News")!;
    await api.move(bm.id, { parentId: news.id }); // arrives via Sync
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(p).resolves.toBe("skipped");
    expect(await parentOf(bm.id)).toBe(news.id);
    expect(classify).not.toHaveBeenCalled();
  });

  it("skips when the bookmark is gone", async () => {
    const bm = await api.create({ parentId: "1", title: "Claude", url: "https://claude.ai/" });
    const p = scheduleAutosort(bm.id, deps);
    await api.remove(bm.id);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(p).resolves.toBe("skipped");
  });

  it("skips while a rebuild lock is held", async () => {
    settings.lock = { device: "other", since: Date.now() };
    const bm = await api.create({ parentId: "1", title: "Claude", url: "https://claude.ai/" });
    const p = scheduleAutosort(bm.id, deps);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(p).resolves.toBe("skipped");
    expect(await parentOf(bm.id)).toBe("1");
  });

  it("ignores an expired lock", async () => {
    settings.lock = { device: "other", since: Date.now() - 31 * 60 * 1000 };
    const bm = await api.create({ parentId: "1", title: "Claude", url: "https://claude.ai/" });
    const p = scheduleAutosort(bm.id, deps);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(p).resolves.toBe("moved");
  });

  it("skips a link that became keepInBar during the wait (rebuild finished)", async () => {
    const bm = await api.create({ parentId: "1", title: "Claude", url: "https://claude.ai/" });
    const p = scheduleAutosort(bm.id, deps);
    settings = { ...settings, keepInBar: [normalizeUrl("https://claude.ai/")] };
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(p).resolves.toBe("skipped");
  });

  it("skips when the bookmark moves while it is being classified", async () => {
    const bm = await api.create({ parentId: "1", title: "Claude", url: "https://claude.ai/" });
    classify.mockImplementation(async () => {
      await api.move(bm.id, { parentId: kiId });
      return LOW;
    });
    const p = scheduleAutosort(bm.id, deps);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(p).resolves.toBe("skipped");
    expect(local.data).toEqual({});
  });

  it("files a low-confidence bookmark into Eingang (created if missing) and stores the top 3 suggestions", async () => {
    classify.mockResolvedValue(LOW);
    const bm = await api.create({ parentId: "3", title: "Mobile", url: "https://www.example.org/x/" });
    const p = scheduleAutosort(bm.id, deps);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(p).resolves.toBe("inbox");
    const inbox = (await api.getChildren("1")).find((n) => n.title === INBOX_TITLE && n.url === undefined);
    expect(inbox).toBeDefined();
    expect(await parentOf(bm.id)).toBe(inbox!.id);
    expect(local.data[suggestionKey(normalizeUrl("https://www.example.org/x/"))]).toEqual([
      { category: "KI", score: 0.3 },
      { category: "News", score: 0.25 },
      { category: "Foto", score: 0.17 },
    ]);
  });

  it("uses an existing Eingang folder and Eingang when the top category folder is missing", async () => {
    const inbox = await api.create({ parentId: "1", title: INBOX_TITLE });
    classify.mockResolvedValue({ ...HIGH, ranked: [{ category: "Gone", score: 0.9 }], confidence: 0.9 });
    const bm = await api.create({ parentId: "2", title: "X", url: "https://x.de/" });
    const p = scheduleAutosort(bm.id, deps);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(p).resolves.toBe("inbox");
    expect(await parentOf(bm.id)).toBe(inbox.id);
  });
});

describe("categories come from the settings only", () => {
  it("never moves into a bar folder that is not a settings category", async () => {
    await api.create({ parentId: "1", title: "Importiert" });
    classify.mockResolvedValue({ ranked: [{ category: "Importiert", score: 0.9 }], confidence: 0.9, source: "model" });
    const bm = await api.create({ parentId: "1", title: "X", url: "https://x.de/" });
    const p = scheduleAutosort(bm.id, deps);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(p).resolves.toBe("inbox");
  });

  it("creates a single Eingang folder for concurrent low-confidence auto-sorts", async () => {
    // all three classifications finish at the same moment, so the three continue in lockstep
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    classify.mockImplementation(async () => {
      await gate;
      return LOW;
    });
    const a = await api.create({ parentId: "1", title: "A", url: "https://a.de/" });
    const b = await api.create({ parentId: "2", title: "B", url: "https://b.de/" });
    const c = await api.create({ parentId: "3", title: "C", url: "https://c.de/" });
    const ps = [a, b, c].map((n) => scheduleAutosort(n.id, { ...deps, random: () => 0 }));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(classify).toHaveBeenCalledTimes(3);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(await Promise.all(ps)).toEqual(["inbox", "inbox", "inbox"]);
    const inboxes = (await api.getChildren("1")).filter((n) => n.title === INBOX_TITLE && n.url === undefined);
    expect(inboxes).toHaveLength(1);
    expect((await api.getChildren(inboxes[0]!.id)).map((n) => n.id).sort()).toEqual([a.id, b.id, c.id].sort());
  });
});

describe("dropStaleSuggestions", () => {
  it("deletes suggestions of norms that are no longer in Eingang", async () => {
    const inbox = await api.create({ parentId: "1", title: INBOX_TITLE });
    await api.create({ parentId: inbox.id, title: "Stay", url: "https://stay.de/" });
    await api.create({ parentId: kiId, title: "Left", url: "https://left.de/" });
    const stay = suggestionKey(normalizeUrl("https://stay.de/"));
    const left = suggestionKey(normalizeUrl("https://left.de/"));
    const gone = suggestionKey(normalizeUrl("https://gone.de/"));
    Object.assign(local.data, { [stay]: [], [left]: [], [gone]: [] });
    await dropStaleSuggestions(["https://stay.de", "https://left.de", "https://gone.de"].map(normalizeUrl), api, local);
    expect(Object.keys(local.data)).toEqual([stay]);
  });
});

describe("considerForAutosort", () => {
  it("schedules a bookmark created in the bar root", async () => {
    const bm = await api.create({ parentId: "1", title: "Claude", url: "https://claude.ai/" });
    const p = considerForAutosort(bm.id, deps);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(p).resolves.toBe("moved");
  });

  it("never schedules a bookmark the user created directly in a category (Ctrl+D into KI)", async () => {
    const bm = await api.create({ parentId: kiId, title: "Claude", url: "https://claude.ai/" });
    await expect(considerForAutosort(bm.id, deps)).resolves.toBe("ignored");
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(classify).not.toHaveBeenCalled();
    expect(await parentOf(bm.id)).toBe(kiId);
  });

  it("never schedules bookmarks in Eingang or the settings folder", async () => {
    const inbox = await api.create({ parentId: "1", title: INBOX_TITLE });
    const sf = await api.create({ parentId: "2", title: SETTINGS_FOLDER });
    const a = await api.create({ parentId: inbox.id, title: "A", url: "https://a.de/" });
    const b = await api.create({ parentId: sf.id, title: "B", url: "data:application/json;base64,e30" });
    await expect(considerForAutosort(a.id, deps)).resolves.toBe("ignored");
    await expect(considerForAutosort(b.id, deps)).resolves.toBe("ignored");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does nothing before a rebuild (no categories in the settings)", async () => {
    settings = { ...settings, categories: [] };
    const bm = await api.create({ parentId: "1", title: "Claude", url: "https://claude.ai/" });
    await expect(considerForAutosort(bm.id, deps)).resolves.toBe("ignored");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ignores ids recorded as Bookmark5's own operations", async () => {
    const bm = await api.create({ parentId: "1", title: "Claude", url: "https://claude.ai/" });
    await recordOwnOps([bm.id], Date.now(), session);
    await expect(considerForAutosort(bm.id, deps)).resolves.toBe("ignored");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("pre-filters folders and non-root parents from the event node without reading the tree", async () => {
    const before = api.calls.length;
    await expect(considerForAutosort("500", deps, new Set(), { parentId: "1" })).resolves.toBe("ignored");
    await expect(
      considerForAutosort("501", deps, new Set(), { parentId: kiId, url: "https://a.de/" }),
    ).resolves.toBe("ignored");
    expect(api.calls.slice(before).filter((c) => c.method === "getTree")).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("passes the pre-filter for a bookmark created in a root", async () => {
    const bm = await api.create({ parentId: "2", title: "Claude", url: "https://claude.ai/" });
    const p = considerForAutosort(bm.id, deps, new Set(), { parentId: "2", url: "https://claude.ai/" });
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(p).resolves.toBe("moved");
  });

  it("treats own ops older than 60 s as expired", async () => {
    const bm = await api.create({ parentId: "1", title: "Claude", url: "https://claude.ai/" });
    await recordOwnOps([bm.id], Date.now() - 61_000, session);
    const p = considerForAutosort(bm.id, deps);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(p).resolves.toBe("moved");
    expect(typeof session.data[ownOpKey(bm.id)]).toBe("number"); // fresh entry from the auto-sort's own move
  });

  it("schedules each bookmark once while it is pending", async () => {
    const bm = await api.create({ parentId: "1", title: "Claude", url: "https://claude.ai/" });
    const pending = new Set<string>();
    const p1 = considerForAutosort(bm.id, deps, pending);
    const p2 = considerForAutosort(bm.id, deps, pending);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await Promise.all([p1, p2])).toEqual(["moved", "ignored"]);
    expect(classify).toHaveBeenCalledTimes(1);
    expect(pending.size).toBe(0);
  });
});

describe("runtime classifier", () => {
  const fill = async () => {
    const sub = await api.create({ parentId: kiId, title: "Tools" });
    await api.create({ parentId: kiId, title: "A1", url: "https://a.de/1" });
    await api.create({ parentId: kiId, title: "A2", url: "https://a.de/2" });
    await api.create({ parentId: sub.id, title: "A3", url: "https://a.de/3" });
    const inbox = await api.create({ parentId: "1", title: INBOX_TITLE });
    await api.create({ parentId: inbox.id, title: "In", url: "https://in.de/" });
    const sf = await api.create({ parentId: "2", title: SETTINGS_FOLDER });
    await api.create({ parentId: sf.id, title: "S", url: "data:application/json;base64,e30" });
    await api.create({ parentId: "2", title: "Loose", url: "https://loose.de/" });
  };

  it("labels bookmarks in category folders (any depth) with the top-level title, without Eingang and .bookmark5", async () => {
    await fill();
    const imported = await api.create({ parentId: "1", title: "Importiert" });
    for (const i of [1, 2, 3, 4]) await api.create({ parentId: imported.id, title: `I${i}`, url: `https://imp.de/${i}` });
    const labeled = labeledEntries(await api.getTree(), new Set(["KI", "News", "Foto"]));
    expect(labeled.map((l) => [l.entry.title, l.category])).toEqual([
      ["A3", "KI"],
      ["A1", "KI"],
      ["A2", "KI"],
    ]);
  });

  it("never learns a label from a bar folder that is not a settings category", async () => {
    await fill();
    const imported = await api.create({ parentId: "1", title: "Importiert" });
    for (const i of [1, 2, 3, 4, 5]) await api.create({ parentId: imported.id, title: `I${i}`, url: `https://imp.de/${i}` });
    const bm = await api.create({ parentId: "1", title: "I6", url: "https://imp.de/6" });
    const c = createRuntimeClassifier({
      api,
      settings: async () => settings,
      getVectors: async () => new Map(),
      embed: async (texts) => texts.map(() => new Float32Array([1, 0])),
    });
    const r = await c.classify(bm.id);
    expect(r.ranked.map((x) => x.category)).not.toContain("Importiert");
    expect(r.source).not.toBe("rule");
  });

  it("falls back to rules + naive Bayes when the model fails (Review Focus 5)", async () => {
    await fill();
    const newA = await api.create({ parentId: "1", title: "A4", url: "https://a.de/4" });
    const other = await api.create({ parentId: "1", title: "Other", url: "https://zzz.org/" });
    const embed = vi.fn(async () => {
      throw new Error("wasm blocked");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const c = createRuntimeClassifier({ api, settings: async () => settings, getVectors: async () => new Map(), embed });
    const r1 = await c.classify(newA.id);
    expect(r1.source).toBe("rule");
    expect(r1.ranked[0]?.category).toBe("KI");
    const r2 = await c.classify(other.id);
    expect(r2.source).toBe("fallback");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("uses vectors when available and caches the context until invalidated", async () => {
    await fill();
    const bm = await api.create({ parentId: "1", title: "New", url: "https://new.de/" });
    const vec = new Float32Array([1, 0]);
    const getVectors = vi.fn(async (es: { norm: string }[]) => new Map(es.map((e) => [e.norm, vec])));
    const embed = vi.fn(async (texts: string[]) => texts.map(() => vec));
    const c = createRuntimeClassifier({ api, settings: async () => settings, getVectors, embed });
    expect((await c.classify(bm.id)).source).toBe("model");
    await c.classify(bm.id);
    expect(embed).toHaveBeenCalledTimes(1);
    const labeledCalls = () => getVectors.mock.calls.filter(([es]) => es.length > 1).length;
    expect(labeledCalls()).toBe(1);
    c.invalidate();
    await c.classify(bm.id);
    expect(labeledCalls()).toBe(2);
    expect(embed).toHaveBeenCalledTimes(1); // same categories: description vectors stay cached
  });
});
