import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fnv1a, getVectors } from "../src/lib/embed-client";
import { bookmarkText } from "../src/lib/classify/text";
import { openDb } from "../src/lib/db";
import type { BookmarkEntry } from "../src/lib/types";
import { normalizeUrl } from "../src/lib/url";

const entry = (id: string, url: string, title = `T${id}`): BookmarkEntry => ({
  id,
  parentId: "1",
  url,
  norm: normalizeUrl(url),
  title,
  dateAdded: 100,
  path: ["Bar"],
  rootKind: "bar",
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

/** Fake embedder: vector [text length, index]. */
const fakeEmbed = () =>
  vi.fn(async (texts: string[]) => texts.map((t, i) => new Float32Array([t.length, i])));

beforeEach(() => {
  (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
});

describe("fnv1a", () => {
  it("returns the 32-bit FNV-1a hash as 8 hex chars", () => {
    expect(fnv1a("")).toBe("811c9dc5");
    expect(fnv1a("a")).toBe("e40c292c");
    expect(fnv1a("foobar")).toBe("bf9cf968");
  });
});

describe("getVectors", () => {
  it("embeds all entries on first run, stores them and sets modelStatus ready", async () => {
    const embed = fakeEmbed();
    const storage = storageStub();
    const a = entry("1", "https://a.example/x");
    const b = entry("2", "https://b.example/y");
    const result = await getVectors([a, b], { embed, storage });
    expect(embed).toHaveBeenCalledTimes(1);
    expect(embed.mock.calls[0]![0]).toEqual([bookmarkText(a), bookmarkText(b)]);
    expect(result.size).toBe(2);
    expect(Array.from(result.get(a.norm)!)).toEqual([bookmarkText(a).length, 0]);
    expect(storage.data.modelStatus).toBe("ready");
    const db = await openDb();
    const rec = await db.get("vectors", b.norm);
    db.close();
    expect(rec?.textHash).toBe(fnv1a(bookmarkText(b)));
  });

  it("only embeds new or changed texts", async () => {
    const storage = storageStub();
    const a = entry("1", "https://a.example/x");
    const b = entry("2", "https://b.example/y");
    await getVectors([a, b], { embed: fakeEmbed(), storage });

    const embed = fakeEmbed();
    const bRenamed = { ...b, title: "renamed" };
    const c = entry("3", "https://c.example/z");
    const result = await getVectors([a, bRenamed, c], { embed, storage });
    expect(embed).toHaveBeenCalledTimes(1);
    expect(embed.mock.calls[0]![0]).toEqual([bookmarkText(bRenamed), bookmarkText(c)]);
    expect(result.size).toBe(3);
    expect(result.get(b.norm)![0]).toBe(bookmarkText(bRenamed).length);
  });

  it("does not call embed when everything is cached", async () => {
    const storage = storageStub();
    const a = entry("1", "https://a.example/x");
    await getVectors([a], { embed: fakeEmbed(), storage });
    const embed = fakeEmbed();
    const result = await getVectors([a], { embed, storage });
    expect(embed).not.toHaveBeenCalled();
    expect(result.size).toBe(1);
  });

  it("embeds duplicates (same norm) once", async () => {
    const embed = fakeEmbed();
    const a = entry("1", "https://a.example/x");
    const a2 = entry("2", "https://www.a.example/x/");
    const result = await getVectors([a, a2], { embed, storage: storageStub() });
    expect(embed.mock.calls[0]![0]).toHaveLength(1);
    expect(result.size).toBe(1);
  });

  it("calls embed in batches of 32", async () => {
    const embed = fakeEmbed();
    const entries = Array.from({ length: 70 }, (_, i) => entry(String(i), `https://e${i}.example/`));
    const result = await getVectors(entries, { embed, storage: storageStub() });
    expect(embed.mock.calls.map((c) => c[0].length)).toEqual([32, 32, 6]);
    expect(result.size).toBe(70);
  });

  it("resolves to an empty map and sets modelStatus error when the model is missing", async () => {
    const storage = storageStub();
    const embed = vi.fn(async (_texts: string[]): Promise<Float32Array[]> => {
      throw new Error("model files missing");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await getVectors([entry("1", "https://a.example/x")], { embed, storage });
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
    expect(result.size).toBe(0);
    expect(storage.data.modelStatus).toBe("error");
  });

  it("keeps cached vectors when embedding fails", async () => {
    const storage = storageStub();
    const a = entry("1", "https://a.example/x");
    await getVectors([a], { embed: fakeEmbed(), storage });
    const embed = vi.fn(async (_texts: string[]): Promise<Float32Array[]> => {
      throw new Error("wasm blocked");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await getVectors([a, entry("2", "https://b.example/y")], { embed, storage });
    warn.mockRestore();
    expect([...result.keys()]).toEqual([a.norm]);
    expect(storage.data.modelStatus).toBe("error");
  });
  it("shares one in-flight embedding between concurrent calls", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const embed = vi.fn(async (texts: string[]) => {
      await gate;
      return texts.map((t, i) => new Float32Array([t.length, i]));
    });
    const storage = storageStub();
    const a = entry("1", "https://a.example/x");
    const b = entry("2", "https://b.example/y");
    const p1 = getVectors([a], { embed, storage });
    const p2 = getVectors([a, b], { embed, storage });
    await new Promise((r) => setTimeout(r, 20));
    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    const embedded = embed.mock.calls.flatMap((c) => c[0]);
    expect(embedded).toEqual([bookmarkText(a), bookmarkText(b)]);
    expect(Array.from(r1.get(a.norm)!)).toEqual(Array.from(r2.get(a.norm)!));
    expect(r2.size).toBe(2);
  });
});
