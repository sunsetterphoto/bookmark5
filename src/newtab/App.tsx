import type { FunctionComponent } from "preact";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { chromeBookmarksApi } from "../lib/bookmarks-api";
import { getAllMeta, getClicks } from "../lib/db";
import { applyFavoriteOps, dedupeFavoriteOps, readFavorites, updateFavorites } from "../lib/favorites";
import { readSettingsStrict } from "../lib/settings";
import { categoryFolders, findRoots } from "../lib/tree";
import { INBOX_TITLE } from "../lib/types";
import { AllTable, defaultDir } from "./AllTable";
import { CardGrid } from "./CardGrid";
import { DRAG_MIME, moveBookmarks, openUrl, readStored, removeBookmarks, writeStored } from "./browser";
import { Preview } from "./Preview";
import { ConfirmDelete, MoveDialog, type FolderOption } from "./Dialogs";
import { t } from "./i18n";
import { IconGrid } from "./IconGrid";
import { InboxSuggestions } from "./InboxSuggestions";
import { ItemList, type RowHandlers } from "./ItemList";
import { LayoutSwitcher } from "./LayoutSwitcher";
import { SettingsDialog, START_VIEW_KEY } from "./Settings";
import { Sidebar, type CategoryNode } from "./Sidebar";
import {
  buildRows,
  createFavoriteWriter,
  defaultLayout,
  effectiveSelection,
  gridMove,
  initialView,
  layoutKey,
  markFavorites,
  parseDropPayload,
  selectRows,
  shouldAutoOpenWizard,
  sortRows,
  validateLayouts,
  validateSort,
  validateStartView,
  validateView,
  type GridKey,
  type Layout,
  type Row,
  type SortDir,
  type SortKey,
  type View,
} from "./state";

type Node = chrome.bookmarks.BookmarkTreeNode;

interface Model {
  rows: Row[];
  categories: CategoryNode[];
  inboxId: string | undefined;
  extraRoots: { id: string; title: string }[];
  /** the bookmarks bar itself, when bookmarks sit directly in it (links kept in the bar) */
  barRoot: { id: string; title: string; count: number } | undefined;
  /** bookmark count per folder id, subfolders included */
  counts: Map<string, number>;
}

async function loadModel(): Promise<Model> {
  const [tree, clicks, meta] = await Promise.all([
    chrome.bookmarks.getTree(),
    getClicks().catch(() => new Map<string, { count: number; lastVisit: number }>()),
    getAllMeta().catch(() => new Map<string, number>()),
  ]);
  const rows = buildRows(tree, clicks, meta);
  const counts = new Map<string, number>();
  for (const r of rows) for (const id of r.folderIds) counts.set(id, (counts.get(id) ?? 0) + 1);

  const folders = categoryFolders(tree);
  const inboxId = folders.find((c) => c.title === INBOX_TITLE)?.id;
  const ids = findRoots(tree);
  const first = tree[0];
  const top: Node[] = tree.length === 1 && first?.id === "0" ? (first.children ?? []) : tree;
  const extraRoots = [ids.other, ids.mobile]
    .map((id) => top.find((n) => n.id === id))
    .filter((n): n is Node => !!n && (counts.get(n.id) ?? 0) > 0)
    .map((n) => ({ id: n.id, title: n.title }));

  const barNode = top.find((n) => n.id === ids.bar);
  const barCount = rows.filter((r) => r.parentId === ids.bar).length;
  const barRoot = barNode && barCount > 0 ? { id: barNode.id, title: barNode.title, count: barCount } : undefined;

  return { rows, categories: folders.filter((c) => c.id !== inboxId), inboxId, extraRoots, barRoot, counts };
}

const VIEW_KEY = "b5.view";
const SORT_KEY = "b5.sort";
const LAYOUTS_KEY = "b5.layouts";
const SIDEBAR_KEY = "b5.sidebarWidth";
const DETAIL_KEY = "b5.detailWidth";
const WIZARD_DISMISSED_KEY = "b5.wizardDismissed";

type WizardComponent = FunctionComponent<{ onClose(): void }>;

/** The rebuild assistant is loaded on demand, so it never slows down the first render. */
function useWizard(): [WizardComponent | null, () => void, () => void] {
  const [comp, setComp] = useState<WizardComponent | null>(null);
  const open = useCallback(() => {
    import("./RebuildWizard").then(
      (m) => setComp(() => m.RebuildWizard),
      (e: unknown) => console.error("Bookmark5: loading the rebuild assistant failed", e),
    );
  }, []);
  const close = useCallback(() => {
    writeStored(WIZARD_DISMISSED_KEY, true);
    setComp(null);
  }, []);
  // First run: the settings have no categories yet (none written by a rebuild; a star may have created
  // the settings bookmark already) and the assistant was never closed on this device.
  useEffect(() => {
    const dismissed = readStored<unknown>(WIZARD_DISMISSED_KEY, null) !== null;
    if (dismissed) return;
    readSettingsStrict(chromeBookmarksApi).then(
      (s) => {
        if (shouldAutoOpenWizard(s, dismissed)) open();
      },
      (e: unknown) => console.warn("Bookmark5: settings lookup failed", e),
    );
  }, [open]);
  return [comp, open, close];
}

function useStoredWidth(key: string, initial: number): [number, (w: number, persist: boolean) => void] {
  const [w, setW] = useState(() => readStored(key, initial));
  const set = useCallback(
    (next: number, persist: boolean) => {
      setW(next);
      if (persist) writeStored(key, next);
    },
    [key],
  );
  return [w, set];
}

/** Vertical drag handle between panes. `sign` = +1 if dragging right grows the pane, -1 otherwise. */
function Resizer({
  width,
  sign,
  min,
  max,
  onWidth,
}: {
  width: number;
  sign: 1 | -1;
  min: number;
  max: number;
  onWidth(w: number, persist: boolean): void;
}) {
  const onPointerDown = (e: PointerEvent): void => {
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    el.classList.add("dragging");
    const startX = e.clientX;
    const calc = (x: number) => Math.min(max, Math.max(min, Math.round(width + sign * (x - startX))));
    const move = (ev: PointerEvent): void => onWidth(calc(ev.clientX), false);
    const up = (ev: PointerEvent): void => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.classList.remove("dragging");
      onWidth(calc(ev.clientX), true);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };
  return (
    <div
      class="resizer"
      role="separator"
      aria-orientation="vertical"
      title={t("resizeHandle")}
      onPointerDown={onPointerDown}
    />
  );
}

const isTyping = (el: EventTarget | null): boolean =>
  el instanceof HTMLElement && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));

export function App() {
  const [model, setModel] = useState<Model | null>(null);
  const [error, setError] = useState(false);
  const [view, setView] = useState<View>(() =>
    initialView(
      validateStartView(readStored<unknown>(START_VIEW_KEY, null)),
      validateView(readStored<unknown>(VIEW_KEY, null)),
    ),
  );
  /** norms of the favorites: the synced list plus local clicks not yet written */
  const [favorites, setFavorites] = useState<ReadonlySet<string>>(() => new Set());
  /**
   * loading until the favorites were read once (the view waits, so it never flashes "empty");
   * error while no read has succeeded yet (the view says so instead of "empty"; nothing is written)
   */
  const [favState, setFavState] = useState<"loading" | "ready" | "error">("loading");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [focusId, setFocusId] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir }>(
    () => validateSort(readStored<unknown>(SORT_KEY, null)) ?? { key: "added", dir: "desc" },
  );
  const [layouts, setLayouts] = useState<Record<string, Layout>>(() =>
    validateLayouts(readStored<unknown>(LAYOUTS_KEY, null)),
  );
  /** columns of the icons/cards grid as rendered; list and details move by 1 */
  const [columns, setColumns] = useState(1);
  const [dialog, setDialog] = useState<"move" | "delete" | "settings" | null>(null);
  const [sidebarW, setSidebarW] = useStoredWidth(SIDEBAR_KEY, 240);
  const [detailW, setDetailW] = useStoredWidth(DETAIL_KEY, 380);
  const [Wizard, openWizard, closeWizard] = useWizard();
  const searchRef = useRef<HTMLInputElement>(null);
  const centerRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<string | null>(null);
  const viewBeforeSearch = useRef<View | null>(null);
  /** payload of the drag started on this page; drops with any other payload are ignored */
  const dragPayload = useRef<string | null>(null);

  // Star clicks: shown at once, written to the favorites bookmark 400 ms after the last click (all ops together).
  const writerRef = useRef<ReturnType<typeof createFavoriteWriter> | null>(null);
  writerRef.current ??= createFavoriteWriter(
    (ops) => updateFavorites(chromeBookmarksApi, ops),
    (stored, pending) => setFavorites(new Set(applyFavoriteOps(stored, pending))),
  );
  const writer = writerRef.current;
  useEffect(() => {
    // The tab goes away: a write started now may be cut off, so hand every unconfirmed click to the
    // service worker, which writes them; the queue is cleared, and refilled if the hand-over fails.
    const onHide = (): void => {
      const ops = writer.drain();
      if (ops.length === 0) return;
      try {
        chrome.runtime.sendMessage({ type: "b5-fav-ops", ops: dedupeFavoriteOps(ops) }).catch((e: unknown) => {
          console.warn("Bookmark5: handing favorites to the service worker failed", e);
          writer.restore(ops);
        });
      } catch (e) {
        console.warn("Bookmark5: handing favorites to the service worker failed", e);
        writer.restore(ops);
      }
    };
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      writer.flush();
    };
  }, [writer]);

  const reload = useCallback(() => {
    // Favorites may have changed through Sync: re-read them, keep the local clicks not yet written.
    // A read that overlapped a finished write is stale (that write's result is already shown).
    // Clicks left over from a failed write are retried on every reload (no loop: a failed write changes nothing).
    writer.retry();
    const writes = writer.writes();
    readFavorites(chromeBookmarksApi).then(
      (stored) => {
        if (writer.writes() === writes) setFavorites(new Set(applyFavoriteOps(stored, writer.pending())));
        setFavState("ready");
      },
      (e: unknown) => {
        console.warn("Bookmark5: reading favorites failed", e);
        setFavState((s) => (s === "ready" ? s : "error"));
      },
    );
    loadModel().then(
      (m) => {
        setModel(m);
        setError(false);
        const alive = new Set(m.rows.map((r) => r.id));
        setSelected((s) =>
          Array.from(s).every((id) => alive.has(id)) ? s : new Set(Array.from(s).filter((id) => alive.has(id))),
        );
        setFocusId((f) => (f && alive.has(f) ? f : null));
      },
      (e: unknown) => {
        console.error("Bookmark5: loading bookmarks failed", e);
        setError(true);
      },
    );
  }, [writer]);

  // Initial load and live refresh on every bookmark change (debounced: Sync and moves fire in bursts).
  useEffect(() => {
    reload();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (): void => {
      clearTimeout(timer);
      timer = setTimeout(reload, 150);
    };
    const events = [
      chrome.bookmarks.onCreated,
      chrome.bookmarks.onRemoved,
      chrome.bookmarks.onChanged,
      chrome.bookmarks.onMoved,
      chrome.bookmarks.onChildrenReordered,
      chrome.bookmarks.onImportEnded,
    ] as chrome.events.Event<() => void>[];
    for (const ev of events) ev.addListener(schedule);
    return () => {
      clearTimeout(timer);
      for (const ev of events) ev.removeListener(schedule);
    };
  }, [reload]);

  // A stored category view may point to a folder that no longer exists.
  useEffect(() => {
    if (model && view.kind === "category" && !model.counts.has(view.folderId) && !isKnownFolder(model, view.folderId)) {
      changeView({ kind: "all" });
    }
  }, [model]);

  const layout: Layout = layouts[layoutKey(view)] ?? defaultLayout(view);
  const isGrid = layout === "icons" || layout === "cards";
  // The sort applies to "All" in every layout and to any view shown as Details (its headers sort).
  const sorted = view.kind === "all" || layout === "details";

  const allRows = useMemo(() => (model ? markFavorites(model.rows, favorites) : []), [model, favorites]);
  const favoriteCount = useMemo(() => allRows.reduce((n, r) => n + (r.favorite ? 1 : 0), 0), [allRows]);

  const visible = useMemo(() => {
    const rows = selectRows(allRows, view, query);
    return sorted ? sortRows(rows, sort.key, sort.dir) : rows;
  }, [allRows, view, query, sort, sorted]);

  const rowById = useMemo(() => new Map(allRows.map((r) => [r.id, r])), [allRows]);
  const focused = focusId ? rowById.get(focusId) : undefined;
  // Only visible selected rows are ever moved or deleted; rows hidden by search or view stay untouched.
  const effective = useMemo(() => effectiveSelection(selected, visible), [selected, visible]);
  // Details, Icons and Cards select like Explorer (Ctrl toggles, Shift ranges); the List opens on Ctrl+click.
  const multiSelect = layout !== "list";

  function changeView(v: View): void {
    setView(v);
    writeStored(VIEW_KEY, v);
    setSelected(new Set());
    setFocusId(null);
    anchorRef.current = null;
    centerRef.current?.scrollTo(0, 0);
  }

  const changeLayout = (l: Layout): void => {
    const next = { ...layouts, [layoutKey(view)]: l };
    setLayouts(next);
    writeStored(LAYOUTS_KEY, next);
    // The List selects one row at a time.
    if (l === "list") {
      setSelected(focusId ? new Set([focusId]) : new Set());
      anchorRef.current = focusId;
    }
  };

  /** Stars or unstars rows (by norm, so duplicates of a URL share the star). */
  const setFavorite = (targets: Row[], on: boolean): void => {
    const norms = [...new Set(targets.map((r) => r.norm))];
    if (norms.length === 0) return;
    setFavorites((cur) => {
      const next = new Set(cur);
      for (const n of norms) {
        if (on) next.add(n);
        else next.delete(n);
      }
      return next;
    });
    for (const norm of norms) writer.toggle({ norm, on });
  };
  const effectiveRows = effective.map((id) => rowById.get(id)).filter((r): r is Row => !!r);

  const onSelectView = (v: View): void => {
    viewBeforeSearch.current = null;
    if (query) setQuery("");
    changeView(v);
  };

  // Search is global: typing switches to "All"; clearing the field returns to the previous view.
  const onQuery = (q: string): void => {
    if (q && !query && view.kind !== "all") {
      viewBeforeSearch.current = view;
      changeView({ kind: "all" });
    } else if (!q && viewBeforeSearch.current) {
      changeView(viewBeforeSearch.current);
      viewBeforeSearch.current = null;
    }
    setQuery(q);
  };

  const selectOnly = (id: string): void => {
    setSelected(new Set([id]));
    setFocusId(id);
    anchorRef.current = id;
  };

  const handlers: RowHandlers = {
    onClick(e, row) {
      if (multiSelect && (e.ctrlKey || e.metaKey)) {
        const next = new Set(selected);
        if (next.has(row.id)) next.delete(row.id);
        else next.add(row.id);
        setSelected(next);
        setFocusId(row.id);
        anchorRef.current = row.id;
      } else if (e.ctrlKey || e.metaKey) {
        openUrl(row.url, true);
      } else if (multiSelect && e.shiftKey && anchorRef.current) {
        const a = visible.findIndex((r) => r.id === anchorRef.current);
        const b = visible.findIndex((r) => r.id === row.id);
        if (a < 0 || b < 0) return selectOnly(row.id);
        const [lo, hi] = a < b ? [a, b] : [b, a];
        setSelected(new Set(visible.slice(lo, hi + 1).map((r) => r.id)));
        setFocusId(row.id);
      } else {
        selectOnly(row.id);
      }
    },
    onDblClick(row) {
      openUrl(row.url, false);
    },
    onAuxClick(e, row) {
      if (e.button !== 1) return;
      e.preventDefault();
      openUrl(row.url, true);
    },
    onDragStart(e, row) {
      const ids = selected.has(row.id) ? effective : [row.id];
      const payload = JSON.stringify(ids);
      dragPayload.current = payload;
      e.dataTransfer?.setData(DRAG_MIME, payload);
      e.dataTransfer?.setData("text/uri-list", row.url);
      if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
    },
    onDragEnd() {
      dragPayload.current = null;
    },
    onToggleFavorite(row) {
      setFavorite([row], !row.favorite);
    },
  };

  const onDropPayload = (raw: string, folderId: string): void => {
    if (raw !== dragPayload.current) return;
    dragPayload.current = null;
    const ids = parseDropPayload(raw, rowById);
    if (ids.length > 0) void moveBookmarks(ids, folderId);
  };

  const onSort = (key: SortKey): void => {
    const next = { key, dir: sort.key === key ? (sort.dir === "asc" ? "desc" : "asc") : defaultDir(key) } as const;
    setSort(next);
    writeStored(SORT_KEY, next);
  };

  // Keyboard: "/" focuses search, ↑/↓ move (Icons/Cards: ←/→ by one cell, ↑/↓ by one row),
  // Enter opens (Ctrl+Enter: new tab), "f" stars/unstars the focused bookmark, Esc clears search.
  // The handler is rebuilt every render and read through a ref, so a key pressed before effects run sees fresh state.
  const keyHandler = useRef<(e: KeyboardEvent) => void>(() => {});
  keyHandler.current = (e: KeyboardEvent): void => {
    if (dialog || Wizard) return;
    const inSearch = e.target === searchRef.current;
    if (e.key === "/" && !isTyping(e.target)) {
      e.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
      return;
    }
    if (isTyping(e.target) && !inSearch) return;
    const vertical = e.key === "ArrowDown" || e.key === "ArrowUp";
    const horizontal = (e.key === "ArrowLeft" || e.key === "ArrowRight") && isGrid && !inSearch;
    if (vertical || horizontal) {
      if (visible.length === 0) return;
      e.preventDefault();
      const i = visible.findIndex((r) => r.id === focusId);
      const j = gridMove(i, e.key as GridKey, isGrid ? columns : 1, visible.length);
      const next = visible[j];
      if (!next) return;
      selectOnly(next.id);
      centerRef.current?.querySelector(`[data-id="${CSS.escape(next.id)}"]`)?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && focused && !(e.target instanceof HTMLButtonElement)) {
      if ((e.target as HTMLElement | null)?.getAttribute?.("role") === "button") return;
      e.preventDefault();
      openUrl(focused.url, e.ctrlKey || e.metaKey);
    } else if (e.key === "f" && !isTyping(e.target) && !e.ctrlKey && !e.metaKey && !e.altKey && focused) {
      e.preventDefault();
      setFavorite([focused], !focused.favorite);
    } else if (e.key === "Escape" && inSearch && query) {
      e.preventDefault();
      onQuery("");
    }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => keyHandler.current(e);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const folderOptions = useMemo((): FolderOption[] => {
    if (!model) return [];
    const out: FolderOption[] = [];
    if (model.inboxId) out.push({ id: model.inboxId, label: t("viewInbox"), depth: 0 });
    for (const c of model.categories) {
      out.push({ id: c.id, label: c.title, depth: 0 });
      for (const s of c.children) out.push({ id: s.id, label: s.title, depth: 1 });
    }
    for (const r of model.extraRoots) out.push({ id: r.id, label: r.title, depth: 0 });
    return out;
  }, [model]);

  const title = viewTitle(view, model);
  const selectedIds = effective;

  return (
    <div class="app" style={{ gridTemplateColumns: `${sidebarW}px auto minmax(280px, 1fr) auto ${detailW}px` }}>
      <Sidebar
        query={query}
        onQuery={onQuery}
        searchRef={searchRef}
        view={view}
        onView={onSelectView}
        total={model?.rows.length ?? 0}
        favoriteCount={favoriteCount}
        counts={model?.counts ?? new Map()}
        inboxId={model?.inboxId}
        categories={model?.categories ?? []}
        extraRoots={model?.extraRoots ?? []}
        barRoot={model?.barRoot}
        onDropPayload={onDropPayload}
        onOpenWizard={openWizard}
        onOpenSettings={() => setDialog("settings")}
      />
      <Resizer width={sidebarW} sign={1} min={180} max={420} onWidth={setSidebarW} />
      <main class="center">
        <header class="center-head">
          <h1 class="center-title">{title}</h1>
          <span class="center-count">{t("countBookmarks", visible.length)}</span>
          <LayoutSwitcher value={layout} onChange={changeLayout} />
          {multiSelect && effective.length > 0 && (
            <div class="toolbar">
              <span class="muted">{t("countSelected", effective.length)}</span>
              <button
                type="button"
                class="btn small"
                onClick={() => setDialog("move")}
                disabled={folderOptions.length === 0}
              >
                {t("actionMoveTo")}
              </button>
              {effectiveRows.some((r) => !r.favorite) && (
                <button type="button" class="btn small" onClick={() => setFavorite(effectiveRows, true)}>
                  {t("actionFavAdd")}
                </button>
              )}
              {effectiveRows.some((r) => r.favorite) && (
                <button type="button" class="btn small" onClick={() => setFavorite(effectiveRows, false)}>
                  {t("actionFavRemove")}
                </button>
              )}
              <button type="button" class="btn small danger-outline" onClick={() => setDialog("delete")}>
                {t("actionDelete")}
              </button>
            </div>
          )}
        </header>
        <div class="center-body" ref={centerRef}>
          {error ? (
            <p class="placeholder">{t("loadError")}</p>
          ) : !model || (view.kind === "favorites" && favState === "loading") ? (
            <p class="placeholder">{t("loading")}</p>
          ) : visible.length === 0 ? (
            <p class="placeholder">
              {query
                ? t("emptySearch")
                : view.kind !== "favorites"
                  ? t("emptyList")
                  : favState === "error"
                    ? t("favLoadError")
                    : t("favEmpty")}
            </p>
          ) : layout === "details" ? (
            <AllTable
              rows={visible}
              selected={selected}
              focusId={focusId}
              sort={sort}
              onSort={onSort}
              handlers={handlers}
            />
          ) : view.kind === "inbox" && layout !== "icons" ? (
            <InboxSuggestions
              rows={visible}
              selected={selected}
              focusId={focusId}
              handlers={handlers}
              categories={model.categories}
              layout={layout === "cards" ? "cards" : "list"}
              onColumns={setColumns}
            />
          ) : layout === "icons" ? (
            <IconGrid rows={visible} selected={selected} focusId={focusId} handlers={handlers} onColumns={setColumns} />
          ) : layout === "cards" ? (
            <CardGrid rows={visible} selected={selected} focusId={focusId} handlers={handlers} onColumns={setColumns} />
          ) : (
            <ItemList rows={visible} selected={selected} focusId={focusId} handlers={handlers} />
          )}
        </div>
      </main>
      <Resizer width={detailW} sign={-1} min={260} max={720} onWidth={setDetailW} />
      <section class="right">
        <Preview
          row={focused ?? null}
          onToggleFavorite={focused ? () => setFavorite([focused], !focused.favorite) : undefined}
          onChangeCategory={() => {
            // The Move dialog acts on the selection; make sure it contains the previewed row.
            if (focused && !effective.includes(focused.id)) setSelected(new Set([focused.id]));
            setDialog("move");
          }}
        />
      </section>
      {dialog === "delete" && (
        <ConfirmDelete
          titles={selectedIds.map((id) => rowById.get(id)?.title ?? id)}
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            setDialog(null);
            setSelected(new Set());
            setFocusId(null);
            void removeBookmarks(selectedIds);
          }}
        />
      )}
      {Wizard && <Wizard onClose={closeWizard} />}
      {dialog === "settings" && <SettingsDialog onClose={() => setDialog(null)} onOpenWizard={openWizard} />}
      {dialog === "move" && (
        <MoveDialog
          count={selectedIds.length}
          folders={folderOptions}
          onCancel={() => setDialog(null)}
          onMove={(folderId) => {
            setDialog(null);
            void moveBookmarks(selectedIds, folderId);
          }}
        />
      )}
    </div>
  );
}

function isKnownFolder(m: Model, id: string): boolean {
  return m.inboxId === id || m.categories.some((c) => c.id === id || c.children.some((s) => s.id === id));
}

function viewTitle(v: View, m: Model | null): string {
  switch (v.kind) {
    case "favorites":
      return t("viewFavorites");
    case "frequent":
      return t("viewFrequent");
    case "recent":
      return t("viewRecent");
    case "all":
      return t("viewAll");
    case "inbox":
      return t("viewInbox");
    case "barRoot":
      return m?.barRoot?.title ?? t("targetBar");
    case "category": {
      for (const c of m?.categories ?? []) {
        if (c.id === v.folderId) return c.title;
        const s = c.children.find((x) => x.id === v.folderId);
        if (s) return `${c.title} › ${s.title}`;
      }
      return m?.extraRoots.find((r) => r.id === v.folderId)?.title ?? "";
    }
  }
}
