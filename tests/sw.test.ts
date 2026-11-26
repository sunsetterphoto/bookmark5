import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { suggestionKey } from "../src/lib/autosort";
import { readFavorites } from "../src/lib/favorites";
import { writeSettings } from "../src/lib/settings";
import { INBOX_TITLE } from "../src/lib/types";
import { normalizeUrl } from "../src/lib/url";
import { createFakeBookmarks, type FakeBookmarks } from "./fake-bookmarks";

type Listener = (...args: unknown[]) => void;
let listeners: Record<string, Listener[]>;
let fake: FakeBookmarks;
let local: Record<string, unknown>;
let kiId: string;

const fire = (name: string, ...args: unknown[]) => listeners[name]?.forEach((l) => l(...args));
const area = (data: Record<string, unknown>) => ({
  get: async (k: string) => (k in data ? { [k]: data[k] } : {}),
  set: async (items: Record<string, unknown>) => void Object.assign(data, items),
  remove: async (k: string | string[]) => void (Array.isArray(k) ? k : [k]).forEach((x) => delete data[x]),
});
const parentOf = async (id: string) => {
  const walk = (ns: chrome.bookmarks.BookmarkTreeNode[]): string | undefined => {
    for (const n of ns) {
      if (n.id === id) return n.parentId;
      const r = walk(n.children ?? []);
      if (r !== undefined) return r;
    }
    return undefined;
  };
  return walk(await fake.getTree());
};

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  listeners = {};
  local = {};
  fake = createFakeBookmarks();
  kiId = (await fake.create({ parentId: "1", title: "KI" })).id;
  await writeSettings(fake, {
    version: 1,
    categories: [{ name: "KI", description: "AI" }],
    keepInBar: [],
    autoThreshold: 0.5,
  });
  const ev = (name: string) => ({ addListener: (l: Listener) => (listeners[name] ??= []).push(l) });
  Object.assign(globalThis, {
    chrome: {
      runtime: { id: "self", onInstalled: ev("installed"), onStartup: ev("startup"), onMessage: ev("message") },
      bookmarks: {
        ...fake,
        onCreated: ev("created"),
        onMoved: ev("moved"),
        onRemoved: ev("removed"),
        onChanged: ev("changed"),
      },
      history: { onVisited: ev("visited") },
      storage: { local: area(local), session: area({}) },
    },
  });
  await import("../src/background/sw");
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

it("never schedules a bookmark the user moved from a category into the bar root", async () => {
  const bm = await fake.create({ parentId: kiId, title: "Claude", url: "https://claude.ai/" });
  await fake.move(bm.id, { parentId: "1" });
  fire("moved", bm.id, { parentId: "1", oldParentId: kiId, index: 1, oldIndex: 0 });
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(await parentOf(bm.id)).toBe("1");
});

it("schedules a bookmark created in the bar root", async () => {
  const bm = await fake.create({ parentId: "1", title: "Claude", url: "https://claude.ai/" });
  fire("created", bm.id, bm);
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(1);
});

it("drops the suggestions of a removed bookmark and of one moved out of Eingang", async () => {
  const inbox = await fake.create({ parentId: "1", title: INBOX_TITLE });
  const a = await fake.create({ parentId: inbox.id, title: "A", url: "https://a.de/" });
  const b = await fake.create({ parentId: inbox.id, title: "B", url: "https://b.de/" });
  const c = await fake.create({ parentId: inbox.id, title: "C", url: "https://c.de/" });
  for (const u of ["https://a.de/", "https://b.de/", "https://c.de/"]) local[suggestionKey(normalizeUrl(u))] = [];
  const nodeA = (await fake.getChildren(inbox.id)).find((n) => n.id === a.id)!;
  await fake.remove(a.id);
  fire("removed", a.id, { parentId: inbox.id, index: 0, node: nodeA });
  await fake.move(b.id, { parentId: kiId });
  fire("moved", b.id, { parentId: kiId, oldParentId: inbox.id, index: 0, oldIndex: 0 });
  await vi.advanceTimersByTimeAsync(0);
  expect(Object.keys(local).sort()).toEqual([suggestionKey(normalizeUrl(c.url!))]);
});

it("reads the tree at most once per move, and only for moves out of Eingang", async () => {
  const inbox = await fake.create({ parentId: "1", title: INBOX_TITLE });
  const sub = await fake.create({ parentId: inbox.id, title: "Sub" });
  const x = await fake.create({ parentId: kiId, title: "X", url: "https://x.de/" });
  const y = await fake.create({ parentId: sub.id, title: "Y", url: "https://y.de/" });
  local[suggestionKey(normalizeUrl("https://y.de/"))] = [];
  local[suggestionKey(normalizeUrl("https://x.de/"))] = [];
  const getTrees = () => fake.calls.filter((c) => c.method === "getTree").length;

  // warm the folder cache with a first move
  await fake.move(x.id, { parentId: "1" });
  fire("moved", x.id, { parentId: "1", oldParentId: kiId, index: 0, oldIndex: 0 });
  await vi.advanceTimersByTimeAsync(0);
  let before = getTrees();
  await fake.move(x.id, { parentId: kiId });
  fire("moved", x.id, { parentId: kiId, oldParentId: "1", index: 0, oldIndex: 0 });
  await vi.advanceTimersByTimeAsync(0);
  expect(getTrees() - before).toBe(0); // not from Eingang: no tree read, suggestions untouched
  expect(suggestionKey(normalizeUrl("https://x.de/")) in local).toBe(true);

  before = getTrees();
  await fake.move(y.id, { parentId: kiId }); // out of a subfolder of Eingang
  fire("moved", y.id, { parentId: kiId, oldParentId: sub.id, index: 0, oldIndex: 0 });
  await vi.advanceTimersByTimeAsync(0);
  expect(getTrees() - before).toBe(1);
  expect(suggestionKey(normalizeUrl("https://y.de/")) in local).toBe(false);
});

it("writes favorite ops handed over by a closing New Tab page; ignores malformed or foreign messages", async () => {
  const send = (msg: unknown, sender: { id?: string }) => {
    const sendResponse = vi.fn();
    const ret = listeners.message!.map((l) => l(msg, sender, sendResponse))[0];
    return { ret, sendResponse };
  };
  expect(send({ type: "b5-fav-ops", ops: [{ norm: 5, on: true }] }, { id: "self" }).ret).toBe(false);
  expect(send({ type: "b5-fav-ops", ops: [{ norm: "x", on: true }] }, { id: "other" }).ret).toBe(false);
  expect(send({ type: "nope" }, { id: "self" }).ret).toBe(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(await readFavorites(fake)).toEqual([]);

  const ok = send({ type: "b5-fav-ops", ops: [{ norm: "https://a.example", on: true }, { norm: "https://b.example", on: true }] }, { id: "self" });
  expect(ok.ret).toBe(true); // async response
  await vi.advanceTimersByTimeAsync(0);
  expect(ok.sendResponse).toHaveBeenCalledWith({ ok: true });
  expect(await readFavorites(fake)).toEqual(["https://a.example", "https://b.example"]);
});
