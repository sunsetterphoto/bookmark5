import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import { getClicks, getMeta, rememberOriginalAdded } from "../src/lib/db";
import { recordVisit, seedClicks, type HistoryApi } from "../src/lib/clicks";
import type { BookmarkEntry } from "../src/lib/types";
import { normalizeUrl } from "../src/lib/url";

const entry = (id: string, url: string, dateAdded = 100): BookmarkEntry => ({
  id,
  parentId: "1",
  url,
  norm: normalizeUrl(url),
  title: url,
  dateAdded,
  path: ["Bar"],
  rootKind: "bar",
});

const v = (visitId: string, visitTime: number, transition = "link"): chrome.history.VisitItem =>
  ({ id: "x", visitId, visitTime, referringVisitId: "0", transition }) as chrome.history.VisitItem;

const fakeHistory = (byUrl: Record<string, chrome.history.VisitItem[]>): HistoryApi => ({
  getVisits: async ({ url }) => byUrl[url] ?? [],
});

const storageStub = () => {
  const data: Record<string, unknown> = {};
  return {
    data,
    get: async (key: string) => (key in data ? { [key]: data[key] } : {}),
    set: async (items: Record<string, unknown>) => {
      Object.assign(data, items);
    },
  };
};

beforeEach(() => {
  (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
});

describe("seedClicks", () => {
  it("counts non-reload visits for each bookmark and runs once", async () => {
    const a = entry("1", "https://a.example/");
    const b = entry("2", "https://b.example/");
    const h = fakeHistory({
      [a.url]: [v("1", 10), v("2", 20), v("3", 30), v("4", 40, "reload")],
      [b.url]: [v("5", 50)],
    });
    const storage = storageStub();
    await seedClicks([a, b], h, storage);
    const clicks = await getClicks();
    expect(clicks.get(a.norm)).toEqual({ count: 3, lastVisit: 30 });
    expect(clicks.get(b.norm)).toEqual({ count: 1, lastVisit: 50 });
    expect(storage.data["clicksSeeded"]).toBe(true);

    // second run is a no-op even with more history
    const h2 = fakeHistory({ [a.url]: [v("1", 10), v("9", 99)] });
    await seedClicks([a, b], h2, storage);
    expect((await getClicks()).get(a.norm)!.count).toBe(3);
  });
});

describe("seedClicks resilience", () => {
  it("skips a failing lookup and non-http urls, still sets the flag", async () => {
    const good = entry("1", "https://good.example/");
    const bad = entry("2", "https://bad.example/");
    const js = entry("3", "javascript:void(0)");
    const h: HistoryApi = {
      getVisits: async ({ url }) => {
        if (url === bad.url) throw new Error("boom");
        if (url === js.url) throw new Error("should not be asked");
        return [v("1", 10)];
      },
    };
    const storage = storageStub();
    await seedClicks([good, bad, js], h, storage);
    const clicks = await getClicks();
    expect(clicks.get(good.norm)!.count).toBe(1);
    expect(clicks.has(bad.norm)).toBe(false);
    expect(storage.data["clicksSeeded"]).toBe(true);
  });
});

describe("recordVisit", () => {
  const a = entry("1", "https://a.example/page");
  const norms = new Set([a.norm]);

  it("counts a new visit once and ignores it the second time", async () => {
    const h = fakeHistory({ [a.url]: [v("1", 10)] });
    expect(await recordVisit(a.url, norms, h)).toBe(true);
    expect((await getClicks()).get(a.norm)).toEqual({ count: 1, lastVisit: 10 });

    expect(await recordVisit(a.url, norms, h)).toBe(false);
    expect((await getClicks()).get(a.norm)!.count).toBe(1);

    const h2 = fakeHistory({ [a.url]: [v("1", 10), v("2", 20)] });
    expect(await recordVisit(a.url, norms, h2)).toBe(true);
    expect((await getClicks()).get(a.norm)).toEqual({ count: 2, lastVisit: 20 });
  });

  it("ignores reload visits", async () => {
    const h = fakeHistory({ [a.url]: [v("1", 10, "reload")] });
    expect(await recordVisit(a.url, norms, h)).toBe(false);
    expect((await getClicks()).size).toBe(0);
  });

  it("ignores URLs that are not bookmarks", async () => {
    const other = "https://other.example/";
    const h = fakeHistory({ [other]: [v("1", 10)] });
    expect(await recordVisit(other, norms, h)).toBe(false);
    expect((await getClicks()).size).toBe(0);
  });

  it("matches by normalized url", async () => {
    const url = "http://www.a.example/page#frag";
    const h = fakeHistory({ [url]: [v("1", 10)] });
    expect(await recordVisit(url, norms, h)).toBe(true);
    expect((await getClicks()).get(a.norm)!.count).toBe(1);
  });

  it("does not recount old visits beyond the 200 retained ids", async () => {
    const visits = Array.from({ length: 250 }, (_, i) => v(String(i), i + 1));
    const h = fakeHistory({ [a.url]: visits });
    expect(await recordVisit(a.url, norms, h)).toBe(true);
    expect((await getClicks()).get(a.norm)!.count).toBe(250);
    expect(await recordVisit(a.url, norms, h)).toBe(false);
    expect((await getClicks()).get(a.norm)!.count).toBe(250);

    const more = fakeHistory({ [a.url]: [...visits, v("250", 251)] });
    expect(await recordVisit(a.url, norms, more)).toBe(true);
    expect((await getClicks()).get(a.norm)).toEqual({ count: 251, lastVisit: 251 });
  });

  it("handles visits given newest-first", async () => {
    const visits = Array.from({ length: 250 }, (_, i) => v(String(i), i + 1)).reverse();
    const h = fakeHistory({ [a.url]: visits });
    expect(await recordVisit(a.url, norms, h)).toBe(true);
    expect(await recordVisit(a.url, norms, h)).toBe(false);
    expect((await getClicks()).get(a.norm)).toEqual({ count: 250, lastVisit: 250 });
  });
});

describe("rememberOriginalAdded", () => {
  it("keeps the older date when called twice", async () => {
    const e = entry("1", "https://a.example/", 500);
    await rememberOriginalAdded([e]);
    await rememberOriginalAdded([{ ...e, dateAdded: 900 }]);
    expect((await getMeta(e.norm))?.originalAdded).toBe(500);
    await rememberOriginalAdded([{ ...e, dateAdded: 200 }]);
    expect((await getMeta(e.norm))?.originalAdded).toBe(200);
  });
});
