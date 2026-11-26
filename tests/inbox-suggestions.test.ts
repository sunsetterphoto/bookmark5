// @vitest-environment happy-dom
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { beforeEach, expect, it, vi } from "vitest";
import { suggestionKey } from "../src/lib/autosort";
import { ownOpKey } from "../src/lib/own-ops";
import { INBOX_TITLE } from "../src/lib/types";
import { normalizeUrl } from "../src/lib/url";
import { buildRows } from "../src/newtab/state";
import { createFakeBookmarks, type FakeBookmarks } from "./fake-bookmarks";

vi.mock("../src/lib/embed-client", () => ({
  embed: vi.fn(async () => {
    throw new Error("no model");
  }),
  getVectors: vi.fn(async () => new Map()),
  fnv1a: (s: string) => String(s.length),
}));

let fake: FakeBookmarks;
let local: Record<string, unknown>;
let session: Record<string, unknown>;
const ids: Record<string, string> = {};

const handlers = { onClick() {}, onDblClick() {}, onAuxClick() {}, onDragStart() {}, onDragEnd() {} };
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 20)));

beforeEach(async () => {
  fake = createFakeBookmarks();
  local = {};
  session = {};
  for (const title of ["KI", "News", "Foto", INBOX_TITLE]) ids[title] = (await fake.create({ parentId: "1", title })).id;
  ids.a = (await fake.create({ parentId: ids[INBOX_TITLE], title: "A", url: "https://a.de/" })).id;
  local[suggestionKey(normalizeUrl("https://a.de/"))] = [
    { category: "KI", score: 0.4 },
    { category: "News", score: 0.3 },
    { category: "Gone", score: 0.2 },
  ];
  const area = (data: Record<string, unknown>) => ({
    get: async (k: string | string[]) => {
      const keys = Array.isArray(k) ? k : [k];
      return Object.fromEntries(keys.filter((x) => x in data).map((x) => [x, data[x]]));
    },
    set: async (items: Record<string, unknown>) => void Object.assign(data, items),
    remove: async (k: string | string[]) => void (Array.isArray(k) ? k : [k]).forEach((x) => delete data[x]),
    getKeys: async () => Object.keys(data), // so a page-side prune would be caught by the search test
  });
  Object.assign(globalThis, {
    chrome: {
      bookmarks: fake,
      storage: { local: area(local), session: area(session) },
      runtime: { getURL: (p: string) => `chrome-extension://x${p}` },
    },
  });
});

const rowsOf = async () =>
  buildRows(await fake.getTree(), new Map(), new Map()).filter((r) => r.parentId === ids[INBOX_TITLE]);

it("shows one-click buttons for stored suggestions whose folder exists; a click files the bookmark", async () => {
  const { InboxSuggestions } = await import("../src/newtab/InboxSuggestions");
  const root = document.createElement("div");
  document.body.append(root);
  const categories = ["KI", "News", "Foto"].map((title) => ({ id: ids[title]!, title }));
  await act(() =>
    render(h(InboxSuggestions, { rows: [], selected: new Set<string>(), focusId: null, handlers, categories }), root),
  );
  const rows = await rowsOf();
  await act(() =>
    render(h(InboxSuggestions, { rows, selected: new Set<string>(), focusId: null, handlers, categories }), root),
  );
  await settle();
  const buttons = [...root.querySelectorAll<HTMLButtonElement>(".suggest-btn")];
  expect(buttons.map((b) => b.textContent)).toEqual(["KI", "News"]); // "Gone" has no folder
  await act(() => buttons[1]!.click());
  await settle();
  const moved = (await fake.getChildren(ids.News!)).map((n) => n.id);
  expect(moved).toEqual([ids.a]);
  expect(typeof session[ownOpKey(ids.a!)]).toBe("number");
  expect(local[suggestionKey(normalizeUrl("https://a.de/"))]).toBeUndefined();
  render(null, root);
});

it("computes and stores missing suggestions", async () => {
  delete local[suggestionKey(normalizeUrl("https://a.de/"))];
  // settings with categories; examples: three k.de bookmarks in KI → domain rule
  const { writeSettings } = await import("../src/lib/settings");
  await writeSettings(fake, {
    version: 1,
    categories: [{ name: "KI", description: "" }, { name: "News", description: "" }],
    keepInBar: [],
    autoThreshold: 0.5,
  });
  for (const i of [1, 2, 3]) await fake.create({ parentId: ids.KI!, title: `K${i}`, url: `https://a.de/${i}` });
  await fake.create({ parentId: ids.News!, title: "N", url: "https://n.de/" });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { InboxSuggestions } = await import("../src/newtab/InboxSuggestions");
  const root = document.createElement("div");
  document.body.append(root);
  const categories = ["KI", "News"].map((title) => ({ id: ids[title]!, title }));
  const rows = await rowsOf();
  await act(() =>
    render(h(InboxSuggestions, { rows, selected: new Set<string>(), focusId: null, handlers, categories }), root),
  );
  await settle();
  await settle();
  warn.mockRestore();
  const stored = local[suggestionKey(normalizeUrl("https://a.de/"))] as { category: string }[];
  expect(stored[0]?.category).toBe("KI");
  expect(root.querySelector(".suggest-btn")?.textContent).toBe("KI");
  render(null, root);
});

it("keeps the suggestions of Eingang bookmarks hidden by a search (filtered rows)", async () => {
  await fake.create({ parentId: ids[INBOX_TITLE]!, title: "B", url: "https://b.de/" });
  const bKey = suggestionKey(normalizeUrl("https://b.de/"));
  local[bKey] = [{ category: "Foto", score: 0.5 }];
  const { InboxSuggestions } = await import("../src/newtab/InboxSuggestions");
  const root = document.createElement("div");
  document.body.append(root);
  const categories = ["KI", "News", "Foto"].map((title) => ({ id: ids[title]!, title }));
  const filtered = (await rowsOf()).filter((r) => r.title === "A");
  expect(filtered).toHaveLength(1);
  await act(() =>
    render(h(InboxSuggestions, { rows: filtered, selected: new Set<string>(), focusId: null, handlers, categories }), root),
  );
  await settle();
  expect(root.querySelectorAll(".suggest-btn")).toHaveLength(2);
  expect(local[bKey]).toEqual([{ category: "Foto", score: 0.5 }]);
  render(null, root);
});
