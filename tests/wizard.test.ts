// @vitest-environment happy-dom
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { beforeEach, expect, it, vi } from "vitest";
import { readSettings } from "../src/lib/settings";
import { flattenTree } from "../src/lib/tree";
import { createFakeBookmarks, type FakeBookmarks } from "./fake-bookmarks";

vi.mock("../src/lib/db", () => ({ rememberOriginalAdded: vi.fn(async () => {}) }));
vi.mock("../src/lib/embed-client", () => ({
  embed: vi.fn(async () => {
    throw new Error("no model");
  }),
  getVectors: vi.fn(async () => new Map()),
  fnv1a: (s: string) => String(s.length),
}));

let fake: FakeBookmarks;
let store: Record<string, unknown>;
let sessionStore: Record<string, unknown>;

beforeEach(async () => {
  store = {};
  sessionStore = {};
  fake = createFakeBookmarks();
  const old = await fake.create({ parentId: "1", title: "Alt" });
  await fake.create({ parentId: old.id, title: "Claude", url: "https://claude.ai/" });
  await fake.create({ parentId: "2", title: "Claude copy", url: "https://www.claude.ai/" });
  await fake.create({ parentId: "3", title: "Heise", url: "https://heise.de/" });
  type Listener = (d: { id: number; state?: { current?: string } }) => void;
  const listeners: Listener[] = [];
  let nextDownload = 0;
  Object.assign(globalThis, {
    chrome: {
      bookmarks: fake,
      storage: {
        local: {
          get: async (k: string | null) => (k === null ? { ...store } : k in store ? { [k]: store[k] } : {}),
          set: async (items: Record<string, unknown>) => void Object.assign(store, items),
          remove: async (keys: string[]) => keys.forEach((k) => delete store[k]),
        },
        session: {
          get: async (k: string) => (k in sessionStore ? { [k]: sessionStore[k] } : {}),
          set: async (items: Record<string, unknown>) => void Object.assign(sessionStore, items),
        },
      },
      downloads: {
        download: async () => {
          const id = ++nextDownload;
          setTimeout(() => listeners.forEach((l) => l({ id, state: { current: "complete" } })), 0);
          return id;
        },
        onChanged: { addListener: (l: Listener) => listeners.push(l), removeListener: () => {} },
      },
    },
  });
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
});

it("walks backup → import → duplicates → apply and rebuilds the tree", async () => {
  const { RebuildWizard } = await import("../src/newtab/RebuildWizard");
  const { rememberOriginalAdded } = await import("../src/lib/db");
  const root = document.createElement("div");
  document.body.append(root);
  await act(() => render(h(RebuildWizard, { onClose() {} }), root));
  const button = (label: string) => [...root.querySelectorAll("button")].find((b) => b.textContent?.includes(label))!;
  const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 20)));

  expect(button("wizardNext").disabled).toBe(true); // no backup yet
  await act(() => button("backupButton").click());
  await settle();
  expect(root.textContent).toContain("backupDone");
  expect(Object.keys(store).filter((k) => k.startsWith("backup:"))).toHaveLength(1);
  await act(() => button("wizardNext").click());
  await settle();

  const input = root.querySelector('input[type="file"]') as HTMLInputElement;
  const bad = new File(["{"], "bad.json");
  Object.defineProperty(input, "files", { value: [bad], configurable: true });
  await act(() => void input.dispatchEvent(new Event("change")));
  await settle();
  expect(root.querySelector(".wz-error")?.textContent).toBe("importErr_json");

  const good = new File(
    [
      JSON.stringify({
        version: 1,
        categories: [{ name: "KI", description: "" }],
        items: { "https://claude.ai": { path: "KI", confidence: 0.9 } },
      }),
    ],
    "seed-assignment.json",
  );
  Object.defineProperty(input, "files", { value: [good], configurable: true });
  await act(() => void input.dispatchEvent(new Event("change")));
  await settle();
  expect(root.querySelectorAll(".wz-scroll .wz-tr")).toHaveLength(3);

  await act(() => button("wizardNext").click());
  await settle();
  expect(root.querySelectorAll('.wz-dupes input[type="checkbox"]:checked')).toHaveLength(1);
  await act(() => button("wizardNext").click());
  await settle();
  expect(root.querySelector(".wz-summary-inbox")).not.toBeNull(); // 1 of 2 moves → Eingang
  expect(root.querySelector(".wz-inbox-confirm")).toBeNull();
  expect(button("applyButton").disabled).toBe(false);
  const add = vi.spyOn(window, "addEventListener");
  const remove = vi.spyOn(window, "removeEventListener");
  await act(() => button("applyButton").click());
  await settle();
  await settle();
  expect(root.textContent).toContain("applyDone");
  expect(rememberOriginalAdded).toHaveBeenCalled();
  const handler = add.mock.calls.find((c) => (c[0] as string) === "beforeunload")?.[1];
  expect(handler).toBeDefined();
  expect(remove.mock.calls.some((c) => (c[0] as string) === "beforeunload" && c[1] === handler)).toBe(true);
  add.mockRestore();
  remove.mockRestore();

  const tree = await fake.getTree();
  const byTitle = Object.fromEntries(flattenTree(tree).map((e) => [e.title, e.path.join("/")]));
  expect(byTitle).toEqual({
    Claude: "Lesezeichenleiste/KI",
    Heise: "Lesezeichenleiste/Eingang",
    "Bookmark5-Einstellungen": "Weitere Lesezeichen/.bookmark5",
  });
  const settings = await readSettings(fake);
  expect(settings.categories).toEqual([{ name: "KI", description: "" }]);
  expect(settings.lock).toBeUndefined();
  // every move of the rebuild is recorded as Bookmark5's own operation (no auto-sort afterwards)
  const moved = fake.calls.filter((c) => c.method === "move").map((c) => c.args[0]);
  expect(moved.length).toBeGreaterThan(0);
  const recorded = Object.keys(sessionStore).filter((k) => k.startsWith("b5.ownOp:")).map((k) => k.slice(9));
  expect(recorded.sort()).toEqual([...new Set(moved)].sort());
});

it("refuses to apply while another device holds the lock and changes nothing", async () => {
  const { acquireLock } = await import("../src/lib/settings");
  await acquireLock(fake, "other-device", Date.now());
  const before = JSON.stringify(flattenTree(await fake.getTree()).map((e) => [e.id, e.parentId]));
  const { RebuildWizard } = await import("../src/newtab/RebuildWizard");
  const root = document.createElement("div");
  document.body.append(root);
  await act(() => render(h(RebuildWizard, { onClose() {} }), root));
  const button = (label: string) => [...root.querySelectorAll("button")].find((b) => b.textContent?.includes(label))!;
  const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 20)));
  await act(() => button("backupButton").click());
  await settle();
  await act(() => button("wizardNext").click());
  await settle();
  const input = root.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File([JSON.stringify({ version: 1, categories: [], items: {} })], "a.json");
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(() => void input.dispatchEvent(new Event("change")));
  await settle();
  await act(() => button("wizardNext").click());
  await settle();
  await act(() => button("wizardNext").click());
  await settle();
  // every move goes to Eingang: Apply needs the extra confirmation first
  expect(root.querySelector(".wz-summary-inbox")?.textContent).toBe("summaryInbox");
  expect(button("applyButton").disabled).toBe(true);
  const confirm = root.querySelector<HTMLInputElement>(".wz-inbox-confirm input")!;
  confirm.checked = true;
  await act(() => void confirm.dispatchEvent(new Event("change")));
  expect(button("applyButton").disabled).toBe(false);
  await act(() => button("applyButton").click());
  await settle();
  expect(root.querySelector(".wz-error")?.textContent).toContain("applyLocked");
  expect(JSON.stringify(flattenTree(await fake.getTree()).map((e) => [e.id, e.parentId]))).toBe(before);
  expect((await readSettings(fake)).lock?.device).toBe("other-device");
});

it("never deletes duplicates the user did not review in step 3", async () => {
  const oldFolderId = (await fake.getChildren("1")).find((n) => n.title === "Alt")!.id;
  const { RebuildWizard } = await import("../src/newtab/RebuildWizard");
  const root = document.createElement("div");
  document.body.append(root);
  await act(() => render(h(RebuildWizard, { onClose() {} }), root));
  const button = (label: string) => [...root.querySelectorAll("button")].find((b) => b.textContent?.includes(label))!;
  const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 20)));
  await act(() => button("backupButton").click());
  await settle();
  await act(() => button("wizardNext").click());
  await settle();
  const input = root.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File(
    [JSON.stringify({ version: 1, categories: [{ name: "KI", description: "" }], items: {} })],
    "a.json",
  );
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(() => void input.dispatchEvent(new Event("change")));
  await settle();
  await act(() => button("wizardStepApply").click()); // jump over step 3 via the stepper
  await settle();
  expect(root.textContent).toContain("dupesNotReviewed");
  const confirm = root.querySelector<HTMLInputElement>(".wz-inbox-confirm input")!;
  confirm.checked = true;
  await act(() => void confirm.dispatchEvent(new Event("change")));
  fake.calls.length = 0;
  await act(() => button("applyButton").click());
  await settle();
  await settle();
  expect(root.textContent).toContain("applyDone");
  // the only remove call is the emptied old folder "Alt"; no bookmark was deleted
  const removed = fake.calls.filter((c) => c.method === "remove").map((c) => c.args[0]);
  expect(removed).toEqual([oldFolderId]);
  expect(flattenTree(await fake.getTree()).filter((e) => e.url.includes("claude"))).toHaveLength(2);
});

it("lists the reviewed duplicates in step 4 and forgets the review when the assignment changes", async () => {
  const { RebuildWizard } = await import("../src/newtab/RebuildWizard");
  const root = document.createElement("div");
  document.body.append(root);
  await act(() => render(h(RebuildWizard, { onClose() {} }), root));
  const button = (label: string) => [...root.querySelectorAll("button")].find((b) => b.textContent?.includes(label))!;
  const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 20)));
  await act(() => button("backupButton").click());
  await settle();
  await act(() => button("wizardNext").click());
  await settle();
  const input = root.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File(
    [JSON.stringify({ version: 1, categories: [{ name: "KI", description: "" }], items: {} })],
    "a.json",
  );
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(() => void input.dispatchEvent(new Event("change")));
  await settle();
  await act(() => button("wizardNext").click());
  await settle();
  await act(() => button("wizardNext").click());
  await settle();
  expect(root.querySelector(".wz-remove-list")?.textContent).toContain("Claude copy");
  // back to step 2, change a target: the duplicates must be reviewed again
  await act(() => button("wizardStepMapping").click());
  await settle();
  const select = root.querySelector(".wz-scroll select") as HTMLSelectElement;
  select.value = "KI";
  await act(() => void select.dispatchEvent(new Event("change")));
  await settle();
  await act(() => button("wizardStepApply").click());
  await settle();
  expect(root.textContent).toContain("dupesNotReviewed");
  expect(root.querySelector(".wz-remove-list")).toBeNull();
});

it("suggests an assignment automatically from the current tree (built-in categories on a first run)", async () => {
  const { RebuildWizard } = await import("../src/newtab/RebuildWizard");
  const { DEFAULT_CATEGORIES } = await import("../src/lib/default-categories");
  const ki = await fake.create({ parentId: "1", title: "KI" });
  await fake.create({ parentId: ki.id, title: "Model hub", url: "https://huggingface.co/" });
  const root = document.createElement("div");
  document.body.append(root);
  await act(() => render(h(RebuildWizard, { onClose() {} }), root));
  const button = (label: string) => [...root.querySelectorAll("button")].find((b) => b.textContent?.includes(label))!;
  const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 20)));
  await act(() => button("backupButton").click());
  await settle();
  await act(() => button("wizardNext").click());
  await settle();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await act(() => button("suggestButton").click());
  await settle();
  warn.mockRestore();
  expect(root.querySelector(".wz-error")).toBeNull();
  // no model and 3 of 4 → Eingang: both warnings
  expect(root.querySelector(".wz-warn-model")?.textContent).toBe("suggestNoModel");
  expect(root.querySelector(".wz-warn-inbox")?.textContent).toBe("suggestMostlyInbox");
  expect(root.querySelectorAll(".wz-scroll .wz-tr")).toHaveLength(4);
  expect(root.textContent).toContain("importLoaded");
  const selects = [...root.querySelectorAll<HTMLSelectElement>(".wz-scroll select")].map((s) => s.value);
  expect(selects).toContain("KI"); // the bookmark already filed in "KI" keeps it
  expect(selects.filter((v) => v === "Eingang")).toHaveLength(3); // no model, no rules → Inbox
  expect(button("wizardNext").disabled).toBe(false);
  expect(DEFAULT_CATEGORIES).toHaveLength(15);
  render(null, root);
});
