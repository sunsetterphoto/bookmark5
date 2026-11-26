import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CATEGORIES } from "../src/lib/default-categories";
import { DEFAULT_SETTINGS, type Settings } from "../src/lib/settings";
import { suggestAssignment, suggestWarnings, SUGGEST_CHUNK } from "../src/lib/suggest";
import { INBOX_TITLE } from "../src/lib/types";
import { normalizeUrl } from "../src/lib/url";
import { createFakeBookmarks } from "./fake-bookmarks";

const setup = async () => {
  const api = createFakeBookmarks();
  const ki = await api.create({ parentId: "1", title: "KI" });
  const news = await api.create({ parentId: "1", title: "News & Artikel" });
  const heise = await api.create({ parentId: news.id, title: "Heise" });
  for (const i of [1, 2, 3]) await api.create({ parentId: ki.id, title: `AI tool ${i}`, url: `https://a.de/${i}` });
  for (const i of [1, 2, 3]) await api.create({ parentId: news.id, title: `Artikel ${i}`, url: `https://n.de/${i}` });
  await api.create({ parentId: heise.id, title: "heise online", url: "https://heise.de/" });
  await api.create({ parentId: "1", title: "Another AI tool", url: "https://a.de/4" });
  await api.create({ parentId: "3", title: "Unrelated", url: "https://zzz.org/" });
  return api;
};

describe("suggestAssignment", () => {
  it("uses the built-in categories on a first run, keeps filed bookmarks and sends unclear ones to Eingang", async () => {
    const api = await setup();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const progress: [number, number][] = [];
    const settings: Settings = { ...structuredClone(DEFAULT_SETTINGS), autoThreshold: 0.7 };
    const { assignment: a, stats } = await suggestAssignment(
      await api.getTree(),
      settings,
      {
        getVectors: async () => new Map(), // model unavailable
        embed: async () => {
          throw new Error("no model");
        },
      },
      (done, total) => progress.push([done, total]),
    );
    warn.mockRestore();
    expect(a.categories).toEqual(DEFAULT_CATEGORIES);
    expect(a.items[normalizeUrl("https://a.de/1")]).toEqual({ path: "KI", confidence: 1 });
    // "Heise" is no child category in the defaults: the bookmark keeps the top-level category
    expect(a.items[normalizeUrl("https://heise.de/")]).toEqual({ path: "News & Artikel", confidence: 1 });
    expect(a.items[normalizeUrl("https://a.de/4")]).toEqual({ path: "KI", confidence: 0.95 }); // domain rule
    expect(a.items[normalizeUrl("https://zzz.org/")]?.path).toBe(INBOX_TITLE);
    // 9 bookmarks: 7 filed, a.de/4 by domain rule, zzz.org → Eingang; no vectors at all
    expect(stats).toEqual({ total: 9, toInbox: 1, usedModel: false });
    expect(suggestWarnings(stats)).toEqual({ noModel: true, mostlyInbox: false });
    expect(progress[0]).toEqual([0, 9]);
    expect(progress.at(-1)).toEqual([9, 9]);
  });

  it("uses the settings' categories and threshold, embeds in chunks and keeps keepInBar", async () => {
    const api = await setup();
    const getVectors = vi.fn(async () => new Map<string, Float32Array>());
    const embed = vi.fn(async (texts: string[]) => texts.map(() => new Float32Array([1, 0])));
    const settings: Settings = {
      version: 1,
      categories: [
        { name: "KI", description: "AI", children: [{ name: "Tools" }] },
        { name: "Other", description: "" },
      ],
      keepInBar: ["https://keep.de"],
      autoThreshold: 0.5,
    };
    const ki = (await api.getChildren("1")).find((n) => n.title === "KI")!;
    const tools = await api.create({ parentId: ki.id, title: "Tools" });
    await api.create({ parentId: tools.id, title: "Tool", url: "https://tool.de/" });
    const { assignment: a, stats } = await suggestAssignment(await api.getTree(), settings, { getVectors, embed }, () => {});
    expect(stats.usedModel).toBe(true); // category vectors came from the model
    expect(stats.total).toBe(10);
    expect(a.items[normalizeUrl("https://tool.de/")]).toEqual({ path: "KI/Tools", confidence: 1 });
    expect(a.categories).toEqual(settings.categories);
    expect(a.keepInBar).toEqual(["https://keep.de"]);
    expect(embed).toHaveBeenCalledWith(["query: KI. AI", "query: Other. "]);
    expect(getVectors).toHaveBeenCalledTimes(Math.ceil(10 / SUGGEST_CHUNK));
    // "News & Artikel" is no category here: its bookmarks are classified, not kept. Examples of KI alone
    // are not used (naive Bayes would vote 100 % KI); without vectors nothing is left → Eingang.
    expect(a.items[normalizeUrl("https://n.de/1")]).toEqual({ path: INBOX_TITLE, confidence: 0 });
    expect(a.items[normalizeUrl("https://a.de/1")]).toEqual({ path: "KI", confidence: 1 });
  });
});

describe("suggestWarnings", () => {
  it("warns about a missing model and when more than half goes to Eingang", () => {
    expect(suggestWarnings({ total: 10, toInbox: 5, usedModel: true })).toEqual({ noModel: false, mostlyInbox: false });
    expect(suggestWarnings({ total: 10, toInbox: 6, usedModel: true })).toEqual({ noModel: false, mostlyInbox: true });
    expect(suggestWarnings({ total: 0, toInbox: 0, usedModel: false })).toEqual({ noModel: true, mostlyInbox: false });
  });
});
