// @vitest-environment happy-dom
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmDelete } from "../src/newtab/Dialogs";
import { Sidebar, storedExpanded } from "../src/newtab/Sidebar";
import type { View } from "../src/newtab/state";

HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};

afterEach(() => {
  localStorage.clear();
  document.body.innerHTML = "";
});

describe("storedExpanded", () => {
  it("keeps only strings from a stored array and ignores anything else", () => {
    expect(storedExpanded()).toEqual([]);
    localStorage.setItem("b5.expanded", JSON.stringify(["1", 2, null, "3"]));
    expect(storedExpanded()).toEqual(["1", "3"]);
    for (const bad of ['{"a":1}', '"12"', "5", "not json"]) {
      localStorage.setItem("b5.expanded", bad);
      expect(storedExpanded()).toEqual([]);
    }
  });
});

describe("Sidebar", () => {
  const props = (view: View, onView = vi.fn()) => ({
    query: "",
    onQuery() {},
    searchRef: { current: null },
    view,
    onView,
    total: 3,
    counts: new Map([["2", 1]]),
    inboxId: undefined,
    categories: [],
    extraRoots: [{ id: "2", title: "Other" }],
    onDropPayload() {},
    onOpenWizard() {},
    onOpenSettings() {},
  });

  it("shows the bookmarks bar with its direct bookmark count and selects the bar root view", async () => {
    localStorage.setItem("b5.expanded", '{"broken":true}');
    const onView = vi.fn();
    const root = document.createElement("div");
    document.body.append(root);
    await act(() =>
      render(h(Sidebar, { ...props({ kind: "all" }, onView), barRoot: { id: "1", title: "Bar", count: 2 } }), root),
    );
    const roots = [...root.querySelectorAll(".nav-roots .nav-item")];
    expect(roots.map((n) => n.textContent)).toEqual(["Bar2", "Other1"]);
    await act(() => (roots[0] as HTMLElement).click());
    expect(onView).toHaveBeenCalledWith({ kind: "barRoot" });
    render(null, root);
  });

  it("has no bar entry without direct bar bookmarks", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    await act(() => render(h(Sidebar, props({ kind: "all" })), root));
    expect([...root.querySelectorAll(".nav-roots .nav-item")].map((n) => n.textContent)).toEqual(["Other1"]);
    render(null, root);
  });
});

describe("ConfirmDelete", () => {
  const show = async (titles: string[]) => {
    const root = document.createElement("div");
    document.body.append(root);
    await act(() => render(h(ConfirmDelete, { titles, onConfirm() {}, onCancel() {} }), root));
    return root;
  };

  it("lists all titles when there are at most five", async () => {
    const root = await show(["A", "B"]);
    expect([...root.querySelectorAll(".delete-list li")].map((n) => n.textContent)).toEqual(["A", "B"]);
  });

  it("lists the first five titles and summarises the rest", async () => {
    const root = await show(["A", "B", "C", "D", "E", "F", "G"]);
    expect([...root.querySelectorAll(".delete-list li")].map((n) => n.textContent)).toEqual([
      "A",
      "B",
      "C",
      "D",
      "E",
      "deleteMore",
    ]);
  });
});
