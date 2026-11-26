// @vitest-environment happy-dom
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { beforeEach, expect, it, vi } from "vitest";
import { readSettings, writeSettings } from "../src/lib/settings";
import { createFakeBookmarks, type FakeBookmarks } from "./fake-bookmarks";

vi.mock("../src/lib/db", () => ({}));

let fake: FakeBookmarks;
let local: Record<string, unknown>;
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 20)));

beforeEach(async () => {
  fake = createFakeBookmarks();
  local = { modelStatus: "error" };
  Object.assign(globalThis, {
    chrome: {
      bookmarks: fake,
      storage: {
        local: {
          get: async (k: string) => (k in local ? { [k]: local[k] } : {}),
          set: async (items: Record<string, unknown>) => void Object.assign(local, items),
        },
      },
    },
  });
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  await writeSettings(fake, {
    version: 1,
    categories: [
      { name: "KI", description: "AI" },
      { name: "Eingang", description: "unsorted" },
    ],
    keepInBar: ["https://keep.de"],
    autoThreshold: 0.5,
    lock: { device: "other", since: 1 },
  });
});

it("saves device label, threshold and descriptions and shows the model notice", async () => {
  const { SettingsDialog } = await import("../src/newtab/Settings");
  const onOpenWizard = vi.fn();
  const root = document.createElement("div");
  document.body.append(root);
  await act(() => render(h(SettingsDialog, { onClose() {}, onOpenWizard }), root));
  await settle();

  expect(root.querySelector(".settings-notice")?.textContent).toBe("settingsModelError");

  const label = root.querySelector<HTMLInputElement>("input.wz-input")!;
  label.value = "Office ";
  await act(() => void label.dispatchEvent(new Event("input")));
  await act(() => void label.dispatchEvent(new Event("blur")));
  await settle();
  expect(local.deviceLabel).toBe("Office");

  const slider = root.querySelector<HTMLInputElement>('input[type="range"]')!;
  expect([slider.min, slider.max, slider.step]).toEqual(["0.3", "0.95", "0.05"]);
  slider.value = "0.75";
  await act(() => void slider.dispatchEvent(new Event("input")));
  await act(() => void slider.dispatchEvent(new Event("change")));
  await settle();
  expect((await readSettings(fake)).autoThreshold).toBe(0.75);

  const areas = root.querySelectorAll("textarea");
  expect(areas).toHaveLength(1); // Eingang has no editable description
  areas[0]!.value = "Artificial intelligence";
  await act(() => void areas[0]!.dispatchEvent(new Event("input")));
  const save = [...root.querySelectorAll("button")].find((b) => b.textContent === "settingsSaveDescriptions")!;
  await act(() => save.click());
  await settle();
  const s = await readSettings(fake);
  expect(s.categories).toEqual([
    { name: "KI", description: "Artificial intelligence" },
    { name: "Eingang", description: "unsorted" },
  ]);
  // everything else is kept
  expect(s.autoThreshold).toBe(0.75);
  expect(s.keepInBar).toEqual(["https://keep.de"]);
  expect(s.lock).toEqual({ device: "other", since: 1 });

  const wizard = [...root.querySelectorAll("button")].find((b) => b.textContent === "wizardOpen")!;
  await act(() => wizard.click());
  expect(onOpenWizard).toHaveBeenCalled();
  render(null, root);
});

it("disables threshold and descriptions with a hint while no settings bookmark exists", async () => {
  fake = createFakeBookmarks();
  (globalThis as unknown as { chrome: { bookmarks: FakeBookmarks } }).chrome.bookmarks = fake;
  const { SettingsDialog } = await import("../src/newtab/Settings");
  const root = document.createElement("div");
  document.body.append(root);
  await act(() => render(h(SettingsDialog, { onClose() {}, onOpenWizard() {} }), root));
  await settle();
  expect(root.querySelector<HTMLInputElement>('input[type="range"]')!.disabled).toBe(true);
  expect(root.querySelector(".settings-needs-rebuild")?.textContent).toBe("settingsNeedsRebuild");
  expect(fake.calls.some((c) => c.method === "create" || c.method === "update")).toBe(false);
  render(null, root);
});

it("enables the threshold when the settings bookmark exists", async () => {
  const { SettingsDialog } = await import("../src/newtab/Settings");
  const root = document.createElement("div");
  document.body.append(root);
  await act(() => render(h(SettingsDialog, { onClose() {}, onOpenWizard() {} }), root));
  await settle();
  expect(root.querySelector<HTMLInputElement>('input[type="range"]')!.disabled).toBe(false);
  expect(root.querySelector(".settings-needs-rebuild")).toBeNull();
  render(null, root);
});
