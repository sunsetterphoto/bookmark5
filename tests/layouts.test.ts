// @vitest-environment happy-dom
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  defaultLayout,
  gridMove,
  LAYOUTS,
  layoutKey,
  validateLayouts,
  type Row,
  type View,
} from "../src/newtab/state";

describe("layouts", () => {
  it("lists the layouts in switcher order", () => {
    expect(LAYOUTS).toEqual(["details", "list", "icons", "cards"]);
  });

  it("keys a view by category id or kind", () => {
    expect(layoutKey({ kind: "category", folderId: "42" })).toBe("category:42");
    expect(layoutKey({ kind: "frequent" })).toBe("frequent");
    expect(layoutKey({ kind: "all" })).toBe("all");
  });

  it("defaults: all → details, favorites → icons, everything else → list", () => {
    expect(defaultLayout({ kind: "all" })).toBe("details");
    expect(defaultLayout({ kind: "category", folderId: "7" })).toBe("list");
    expect(defaultLayout({ kind: "frequent" })).toBe("list");
    expect(defaultLayout({ kind: "inbox" })).toBe("list");
    expect(defaultLayout({ kind: "favorites" } as unknown as View)).toBe("icons");
  });

  it("drops invalid stored entries", () => {
    expect(validateLayouts({ a: "icons", b: "x", c: 3 })).toEqual({ a: "icons" });
    expect(validateLayouts(null)).toEqual({});
    expect(validateLayouts(["icons"])).toEqual({});
    expect(validateLayouts("cards")).toEqual({});
  });
});

describe("gridMove", () => {
  // 3 columns, 8 items:  0 1 2 / 3 4 5 / 6 7
  it("right at the end of a row wraps to the next index", () => {
    expect(gridMove(2, "ArrowRight", 3, 8)).toBe(3);
    expect(gridMove(3, "ArrowLeft", 3, 8)).toBe(2);
  });
  it("left/right clamp at the ends", () => {
    expect(gridMove(0, "ArrowLeft", 3, 8)).toBe(0);
    expect(gridMove(7, "ArrowRight", 3, 8)).toBe(7);
  });
  it("up/down move by one row", () => {
    expect(gridMove(4, "ArrowUp", 3, 8)).toBe(1);
    expect(gridMove(1, "ArrowDown", 3, 8)).toBe(4);
  });
  it("up from the first row stays", () => {
    expect(gridMove(1, "ArrowUp", 3, 8)).toBe(1);
  });
  it("down into a shorter last row lands on its last item", () => {
    expect(gridMove(5, "ArrowDown", 3, 8)).toBe(7);
  });
  it("down from the last row stays on the current item (file manager)", () => {
    expect(gridMove(6, "ArrowDown", 3, 8)).toBe(6);
    expect(gridMove(7, "ArrowDown", 3, 8)).toBe(7);
    expect(gridMove(4, "ArrowDown", 3, 6)).toBe(4);
  });
  it("columns = 1 behaves like a list", () => {
    expect(gridMove(2, "ArrowDown", 1, 5)).toBe(3);
    expect(gridMove(2, "ArrowUp", 1, 5)).toBe(1);
    expect(gridMove(0, "ArrowUp", 1, 5)).toBe(0);
    expect(gridMove(4, "ArrowDown", 1, 5)).toBe(4);
  });
  it("with no focus starts at the first or last item", () => {
    expect(gridMove(-1, "ArrowDown", 3, 8)).toBe(0);
    expect(gridMove(-1, "ArrowRight", 3, 8)).toBe(0);
    expect(gridMove(-1, "ArrowUp", 3, 8)).toBe(7);
    expect(gridMove(-1, "ArrowLeft", 3, 8)).toBe(7);
  });
  it("ignores bad column counts", () => {
    expect(gridMove(2, "ArrowDown", 0, 5)).toBe(3);
  });
});

function row(i: number): Row {
  return {
    id: `id${i}`,
    parentId: "1",
    title: `Title ${i}`,
    url: `https://site${i}.example/`,
    norm: `https://site${i}.example/`,
    path: ["Bar", "KI"],
    rootKind: "bar",
    dateAdded: 1_700_000_000_000,
    clicks: i,
    lastVisit: 0,
    added: 1_700_000_000_000,
    category: "KI",
    domain: `site${i}.example`,
    oldPath: "Bar / KI",
    folderIds: ["1"],
  } as Row;
}

describe("grids", () => {
  beforeEach(() => {
    Object.assign(globalThis, {
      chrome: {
        runtime: { getURL: (p: string) => `chrome-extension://x${p}` },
        i18n: { getMessage: (k: string, subs: string[] = []) => (subs.length ? `${k}:${subs.join(",")}` : k) },
      },
    });
  });

  const mount = async (comp: unknown, rows: Row[]) => {
    const handlers = {
      onClick: vi.fn(),
      onDblClick: vi.fn(),
      onAuxClick: vi.fn(),
      onDragStart: vi.fn(),
      onDragEnd: vi.fn(),
    };
    const onColumns = vi.fn();
    const root = document.createElement("div");
    document.body.append(root);
    await act(() =>
      render(
        h(comp as never, { rows, selected: new Set(["id1"]), focusId: "id1", handlers, onColumns }),
        root,
      ),
    );
    return { root, handlers, onColumns };
  };

  it("IconGrid shows one tile per row with title, 32px favicon and tooltip; click and dblclick reach the handlers", async () => {
    const { IconGrid } = await import("../src/newtab/IconGrid");
    const rows = [row(0), row(1), row(2)];
    const { root, handlers, onColumns } = await mount(IconGrid, rows);
    const tiles = [...root.querySelectorAll<HTMLElement>("[data-id]")];
    expect(tiles).toHaveLength(3);
    expect(tiles.map((t) => t.querySelector(".tile-title")?.textContent)).toEqual(["Title 0", "Title 1", "Title 2"]);
    expect(tiles[0]!.title).toBe("Title 0\nsite0.example");
    expect(tiles[0]!.querySelector("img")?.getAttribute("src")).toContain("size=32");
    expect(tiles[1]!.classList.contains("selected")).toBe(true);
    expect(tiles[1]!.classList.contains("focused")).toBe(true);
    expect(onColumns).toHaveBeenCalled();

    await act(() => {
      tiles[2]!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(handlers.onClick).toHaveBeenCalledTimes(1);
    expect(handlers.onClick.mock.calls[0]![1]).toBe(rows[2]);
    await act(() => {
      tiles[0]!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(handlers.onDblClick).toHaveBeenCalledWith(rows[0]);
  });

  it("CardGrid shows title, domain and clicks per card and renders the extra cell", async () => {
    const { CardGrid } = await import("../src/newtab/CardGrid");
    const rows = [row(0), row(5)];
    const root = document.createElement("div");
    document.body.append(root);
    const handlers = { onClick: vi.fn(), onDblClick: vi.fn(), onAuxClick() {}, onDragStart() {}, onDragEnd() {} };
    await act(() =>
      render(
        h(CardGrid, {
          rows,
          selected: new Set<string>(),
          focusId: null,
          handlers,
          onColumns() {},
          extra: (r: Row) => h("span", { class: "x" }, `extra-${r.id}`),
        }),
        root,
      ),
    );
    const cards = [...root.querySelectorAll<HTMLElement>("[data-id]")];
    expect(cards).toHaveLength(2);
    expect(cards[1]!.querySelector(".card-title")?.textContent).toBe("Title 5");
    expect(cards[1]!.querySelector(".card-domain")?.textContent).toBe("site5.example");
    expect(cards[1]!.querySelector(".card-meta")?.textContent).toContain("detailClicksValue:5");
    expect(cards[1]!.querySelector(".x")?.textContent).toBe("extra-id5");
    await act(() => {
      cards[0]!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(handlers.onDblClick).toHaveBeenCalledWith(rows[0]);
  });
});

describe("countColumns / useGridColumns", () => {
  const tops = new Map<string, number>();
  let observers: { cb: () => void; disconnected: boolean }[] = [];

  beforeEach(() => {
    Object.assign(globalThis, {
      chrome: {
        runtime: { getURL: (p: string) => `chrome-extension://x${p}` },
        i18n: { getMessage: (k: string) => k },
      },
    });
    Object.defineProperty(HTMLElement.prototype, "offsetTop", {
      configurable: true,
      get(this: HTMLElement) {
        return tops.get(this.dataset.id ?? "") ?? 0;
      },
    });
    observers = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        o: { cb: () => void; disconnected: boolean };
        constructor(cb: () => void) {
          this.o = { cb, disconnected: false };
          observers.push(this.o);
        }
        observe() {}
        disconnect() {
          this.o.disconnected = true;
        }
      },
    );
  });

  const layoutRows = (perRow: number, count: number) => {
    tops.clear();
    for (let i = 0; i < count; i++) tops.set(`id${i}`, Math.floor(i / perRow) * 100);
  };

  it("counts the tiles sharing the first tile's offsetTop", async () => {
    const { countColumns } = await import("../src/newtab/IconGrid");
    const ul = document.createElement("ul");
    expect(countColumns(ul)).toBe(1);
    for (let i = 0; i < 7; i++) {
      const li = document.createElement("li");
      li.dataset.id = `id${i}`;
      ul.append(li);
    }
    layoutRows(3, 7);
    expect(countColumns(ul)).toBe(3);
    layoutRows(10, 7);
    expect(countColumns(ul)).toBe(7);
  });

  it("reports the column count on mount and again when the grid is resized", async () => {
    const { IconGrid } = await import("../src/newtab/IconGrid");
    layoutRows(4, 6);
    const onColumns = vi.fn();
    const root = document.createElement("div");
    document.body.append(root);
    const handlers = { onClick() {}, onDblClick() {}, onAuxClick() {}, onDragStart() {}, onDragEnd() {} };
    const rows = [0, 1, 2, 3, 4, 5].map(row);
    await act(() => render(h(IconGrid, { rows, selected: new Set<string>(), focusId: null, handlers, onColumns }), root));
    expect(onColumns).toHaveBeenLastCalledWith(4);
    layoutRows(2, 6);
    observers.at(-1)!.cb();
    expect(onColumns).toHaveBeenLastCalledWith(2);
    await act(() => render(null, root));
    expect(observers.at(-1)!.disconnected).toBe(true);
    vi.unstubAllGlobals();
  });
});
