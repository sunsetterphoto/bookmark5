// @vitest-environment happy-dom
import { h, render } from "preact";
import { useState } from "preact/hooks";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFavorites, updateFavorites } from "../src/lib/favorites";
import { findSettingsBookmark, writeSettings } from "../src/lib/settings";
import { createFakeBookmarks, type FakeBookmarks } from "./fake-bookmarks";

vi.mock("../src/lib/db", () => ({
  getClicks: async () => new Map(),
  getAllMeta: async () => new Map(),
}));
vi.mock("../src/newtab/RebuildWizard", () => ({
  RebuildWizard: () => h("div", { class: "fake-wizard" }, "wizard"),
}));

let fake: FakeBookmarks;
let listeners: Map<string, Set<() => void>>;
const settle = (ms = 30) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

function event(name: string) {
  const set = new Set<() => void>();
  listeners.set(name, set);
  return { addListener: (f: () => void) => set.add(f), removeListener: (f: () => void) => set.delete(f) };
}

beforeEach(() => {
  fake = createFakeBookmarks();
  listeners = new Map();
  const local: Record<string, unknown> = {};
  Object.assign(globalThis, {
    chrome: {
      bookmarks: {
        ...fake,
        onCreated: event("onCreated"),
        onRemoved: event("onRemoved"),
        onChanged: event("onChanged"),
        onMoved: event("onMoved"),
        onChildrenReordered: event("onChildrenReordered"),
        onImportEnded: event("onImportEnded"),
      },
      runtime: {
        id: "x",
        getURL: (p: string) => `chrome-extension://x${p}`,
        sendMessage: vi.fn(async () => ({ ok: true })),
      },
      i18n: { getMessage: (k: string, subs: string[] = []) => (subs.length ? `${k}:${subs.join(",")}` : k) },
      storage: {
        local: {
          get: async (k: string | string[]) => {
            const keys = Array.isArray(k) ? k : [k];
            return Object.fromEntries(keys.filter((x) => x in local).map((x) => [x, local[x]]));
          },
          set: async (items: Record<string, unknown>) => void Object.assign(local, items),
          remove: async () => {},
        },
      },
      tabs: { create: vi.fn(async () => ({})), update: vi.fn(async () => ({})) },
      // never resolves: the live preview iframe is not mounted in tests
      declarativeNetRequest: { updateSessionRules: () => new Promise(() => {}) },
    },
  });
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  CSS.escape ??= (s: string) => s;
});

afterEach(() => {
  localStorage.clear();
  document.body.innerHTML = "";
});

async function addBookmarks(n: number): Promise<void> {
  const kiFolder = await fake.create({ parentId: "1", title: "KI" });
  for (let i = 0; i < n; i++) await fake.create({ parentId: kiFolder.id, title: `B${i}`, url: `https://b${i}.example/` });
}

async function mountApp(): Promise<HTMLElement> {
  const { App } = await import("../src/newtab/App");
  const root = document.createElement("div");
  document.body.append(root);
  await act(() => render(h(App, {}), root));
  await settle();
  return root;
}

const stars = (root: HTMLElement) => [...root.querySelectorAll<HTMLButtonElement>(".center-body button.star")];
const click = (el: HTMLElement) => act(() => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));

describe("Star", () => {
  it("toggles aria-pressed and label without reaching the row's onClick", async () => {
    const { Star } = await import("../src/newtab/Star");
    const onRow = vi.fn();
    function Host() {
      const [on, setOn] = useState(false);
      return h("li", { onClick: onRow, onDblClick: onRow }, h(Star, { on, onToggle: () => setOn(!on) }));
    }
    const root = document.createElement("div");
    document.body.append(root);
    await act(() => render(h(Host, {}), root));
    const btn = root.querySelector<HTMLButtonElement>("button.star")!;
    expect(btn.type).toBe("button");
    expect(btn.getAttribute("aria-pressed")).toBe("false");
    expect(btn.getAttribute("aria-label")).toBe("favAdd");
    await click(btn);
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    expect(btn.getAttribute("aria-label")).toBe("favRemove");
    await act(() => void btn.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(onRow).not.toHaveBeenCalled();
  });
});

describe("App favorites", () => {
  it("shows the friendly empty state in an empty favorites view", async () => {
    await addBookmarks(2);
    localStorage.setItem("b5.wizardDismissed", "true");
    localStorage.setItem("b5.startView", JSON.stringify("favorites"));
    const root = await mountApp();
    expect(root.querySelector(".center-title")?.textContent).toBe("viewFavorites");
    expect(root.querySelector(".center-body .placeholder")?.textContent).toBe("favEmpty");
  });

  it("a star before any rebuild writes only the favorites bookmark and the wizard still auto-opens", async () => {
    await addBookmarks(3);
    localStorage.setItem("b5.view", JSON.stringify({ kind: "all" }));
    const root = await mountApp();
    expect(root.querySelector(".fake-wizard")).not.toBeNull();
    expect(await findSettingsBookmark(fake)).toBeUndefined();

    await click(stars(root)[1]!);
    expect(stars(root)[1]!.getAttribute("aria-pressed")).toBe("true");
    await settle(500);
    expect(await readFavorites(fake)).toEqual(["https://b1.example"]);
    expect(await findSettingsBookmark(fake)).toBeUndefined();

    // a new tab: the wizard still opens because the settings have no categories
    render(null, root);
    const again = await mountApp();
    expect(again.querySelector(".fake-wizard")).not.toBeNull();
  });

  it("does not auto-open the wizard when settings have categories", async () => {
    await addBookmarks(1);
    await writeSettings(fake, { version: 1, categories: [{ name: "KI", description: "" }], keepInBar: [], autoThreshold: 0.5 });
    const root = await mountApp();
    expect(root.querySelector(".fake-wizard")).toBeNull();
  });

  it("five quick stars and a star/unstar of the same bookmark all land in one write", async () => {
    await addBookmarks(6);
    localStorage.setItem("b5.wizardDismissed", "true");
    localStorage.setItem("b5.view", JSON.stringify({ kind: "all" }));
    const root = await mountApp();
    const updatesBefore = fake.calls.filter((c) => c.method === "create" || c.method === "update").length;
    for (let i = 0; i < 5; i++) await click(stars(root)[i]!);
    await click(stars(root)[5]!);
    await click(stars(root)[5]!);
    expect(stars(root).filter((b) => b.getAttribute("aria-pressed") === "true")).toHaveLength(5);
    await settle(500);
    const writes = fake.calls.filter((c) => c.method === "create" || c.method === "update").length - updatesBefore;
    expect(writes).toBe(2); // one write: .bookmark5 folder + favorites bookmark created
    expect([...(await readFavorites(fake))].sort()).toEqual([0, 1, 2, 3, 4].map((i) => `https://b${i}.example`));
    // the sidebar counts them
    const fav = [...root.querySelectorAll(".nav-item")].find((n) => n.textContent?.includes("viewFavorites"));
    expect(fav?.querySelector(".nav-count")?.textContent).toBe("5");
  });

  it("picks up favorites changed by Sync through the bookmark change reload", async () => {
    await addBookmarks(2);
    localStorage.setItem("b5.wizardDismissed", "true");
    localStorage.setItem("b5.view", JSON.stringify({ kind: "favorites" }));
    const root = await mountApp();
    expect(root.querySelector(".center-body .placeholder")?.textContent).toBe("favEmpty");
    await updateFavorites(fake, [{ norm: "https://b0.example", on: true }]);
    for (const f of listeners.get("onChanged")!) f();
    await settle(250);
    const tiles = root.querySelectorAll(".center-body [data-id]");
    expect(tiles).toHaveLength(1);
    expect(tiles[0]!.textContent).toContain("B0");
  });

  it("Details toolbar marks and unmarks the selection", async () => {
    await addBookmarks(3);
    localStorage.setItem("b5.wizardDismissed", "true");
    localStorage.setItem("b5.view", JSON.stringify({ kind: "all" }));
    const root = await mountApp();
    const rows = [...root.querySelectorAll<HTMLElement>("tbody tr")];
    await click(rows[0]!);
    await act(() => void rows[2]!.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })));
    const btn = (label: string) => [...root.querySelectorAll<HTMLButtonElement>(".toolbar button")].find((b) => b.textContent === label);
    await click(btn("actionFavAdd")!);
    expect(stars(root).every((b) => b.getAttribute("aria-pressed") === "true")).toBe(true);
    expect(btn("actionFavAdd")).toBeUndefined();
    await click(btn("actionFavRemove")!);
    expect(stars(root).some((b) => b.getAttribute("aria-pressed") === "true")).toBe(false);
    await settle(500);
    expect(await readFavorites(fake)).toEqual([]);
  });

  it("a failed write is retried on the next bookmark change reload", async () => {
    await addBookmarks(2);
    localStorage.setItem("b5.wizardDismissed", "true");
    localStorage.setItem("b5.view", JSON.stringify({ kind: "all" }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bookmarks = (globalThis as unknown as { chrome: { bookmarks: { create: typeof fake.create } } }).chrome.bookmarks;
    let fail = true;
    bookmarks.create = (d) => (fail ? Promise.reject(new Error("quota")) : fake.create(d));
    try {
      const root = await mountApp();
      await click(stars(root)[0]!);
      await settle(500);
      expect(await readFavorites(fake)).toEqual([]);
      expect(stars(root)[0]!.getAttribute("aria-pressed")).toBe("true"); // the click is kept
      fail = false;
      await settle(500); // no retry loop on its own
      expect(await readFavorites(fake)).toEqual([]);
      for (const f of listeners.get("onMoved")!) f();
      await settle(250);
      expect(await readFavorites(fake)).toEqual(["https://b0.example"]);
    } finally {
      warn.mockRestore();
    }
  });

  it("shows an error line in the favorites view when the first read fails", async () => {
    await addBookmarks(1);
    localStorage.setItem("b5.wizardDismissed", "true");
    localStorage.setItem("b5.view", JSON.stringify({ kind: "favorites" }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bookmarks = (globalThis as unknown as { chrome: { bookmarks: { getTree: typeof fake.getTree } } }).chrome.bookmarks;
    let calls = 0;
    // the favorites read (first getTree of the reload) fails, loadModel's succeeds
    bookmarks.getTree = () => (++calls === 1 ? Promise.reject(new Error("api")) : fake.getTree());
    try {
      const root = await mountApp();
      expect(root.querySelector(".center-body .placeholder")?.textContent).toBe("favLoadError");
      expect(fake.calls.some((c) => c.method === "create" && (c.args[0] as { title?: string }).title === ".bookmark5")).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  it("row stars are out of the Tab order, the preview star is tabbable, and \"f\" toggles the focused row", async () => {
    await addBookmarks(3);
    localStorage.setItem("b5.wizardDismissed", "true");
    localStorage.setItem("b5.view", JSON.stringify({ kind: "all" }));
    const root = await mountApp();
    expect(stars(root).every((b) => b.tabIndex === -1)).toBe(true);
    const rows = [...root.querySelectorAll<HTMLElement>("tbody tr")];
    await click(rows[1]!);
    const preview = root.querySelector<HTMLButtonElement>(".right button.star")!;
    expect(preview.getAttribute("tabindex")).toBeNull();
    const key = (k: string, target: EventTarget = document.body, init: KeyboardEventInit = {}) =>
      act(() => void target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, ...init })));
    await key("f");
    expect(stars(root)[1]!.getAttribute("aria-pressed")).toBe("true");
    expect(preview.getAttribute("aria-pressed")).toBe("true");
    await key("f", document.body, { ctrlKey: true }); // Ctrl+F stays the browser's find
    expect(stars(root)[1]!.getAttribute("aria-pressed")).toBe("true");
    const search = root.querySelector<HTMLInputElement>('input[type="search"]')!;
    await key("f", search); // typing in the search field never toggles
    expect(stars(root)[1]!.getAttribute("aria-pressed")).toBe("true");
    await key("f");
    expect(stars(root)[1]!.getAttribute("aria-pressed")).toBe("false");
    await settle(500);
    expect(await readFavorites(fake)).toEqual([]);
  });

  it("on pagehide hands unwritten clicks to the service worker and clears its queue", async () => {
    await addBookmarks(2);
    localStorage.setItem("b5.wizardDismissed", "true");
    localStorage.setItem("b5.view", JSON.stringify({ kind: "all" }));
    const send = (globalThis as unknown as { chrome: { runtime: { sendMessage: ReturnType<typeof vi.fn> } } }).chrome.runtime
      .sendMessage;
    const root = await mountApp();
    await click(stars(root)[1]!);
    await click(stars(root)[0]!);
    await click(stars(root)[1]!);
    await click(stars(root)[1]!);
    await act(() => void window.dispatchEvent(new Event("pagehide")));
    // deduped by norm, the last op wins
    expect(send).toHaveBeenCalledWith({
      type: "b5-fav-ops",
      ops: [
        { norm: "https://b0.example", on: true },
        { norm: "https://b1.example", on: true },
      ],
    });
    await settle(500);
    // the page itself does not write them as well
    expect(fake.calls.some((c) => c.method === "create" && (c.args[0] as { title?: string }).title === "Bookmark5-Favoriten")).toBe(
      false,
    );
    await act(() => void window.dispatchEvent(new Event("pagehide")));
    expect(send).toHaveBeenCalledTimes(1);
    render(null, root);
  });

  it("switching to the list layout collapses the selection to the focused row", async () => {
    await addBookmarks(3);
    localStorage.setItem("b5.wizardDismissed", "true");
    localStorage.setItem("b5.view", JSON.stringify({ kind: "all" }));
    const root = await mountApp();
    const rows = [...root.querySelectorAll<HTMLElement>("tbody tr")];
    await click(rows[0]!);
    await act(() => void rows[2]!.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })));
    expect(root.querySelectorAll('tbody tr[aria-selected="true"]')).toHaveLength(3);
    const listBtn = root.querySelector<HTMLButtonElement>('.layout-btn[aria-label="layoutList"]')!;
    await click(listBtn);
    const selected = root.querySelectorAll('.item-list [aria-selected="true"]');
    expect(selected).toHaveLength(1);
    expect((selected[0] as HTMLElement).dataset.id).toBe(rows[2]!.dataset.id);
  });
});

describe("Settings start view", () => {
  it("stores the start view locally, even without a settings bookmark", async () => {
    const { SettingsDialog } = await import("../src/newtab/Settings");
    const root = document.createElement("div");
    document.body.append(root);
    await act(() => render(h(SettingsDialog, { onClose() {}, onOpenWizard() {} }), root));
    await settle();
    const select = root.querySelector<HTMLSelectElement>("select.start-view")!;
    expect(select.value).toBe("last");
    expect([...select.options].map((o) => o.value)).toEqual(["favorites", "frequent", "recent", "all", "last"]);
    expect([...select.options].map((o) => o.textContent)).toEqual([
      "startViewFavorites",
      "startViewFrequent",
      "startViewRecent",
      "startViewAll",
      "startViewLast",
    ]);
    select.value = "favorites";
    await act(() => void select.dispatchEvent(new Event("change")));
    expect(JSON.parse(localStorage.getItem("b5.startView")!)).toBe("favorites");
    expect(await findSettingsBookmark(fake)).toBeUndefined();
  });
});
