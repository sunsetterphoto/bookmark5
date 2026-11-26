import type { ComponentChildren, RefObject } from "preact";
import { useState } from "preact/hooks";
import { DRAG_MIME, readStored, writeStored } from "./browser";
import { t } from "./i18n";
import type { View } from "./state";

const ICONS = {
  search: "M11 11l3 3M12.5 7a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0z",
  star: "M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z",
  trend: "M1.5 11.5l4-4 3 3 6-6M10.5 4.5h4v4",
  clock: "M8 4.5V8l2.3 1.5M14.5 8a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0z",
  all: "M2.5 4h11M2.5 8h11M2.5 12h11",
  inbox: "M1.5 9.5l2-6.5h9l2 6.5v4h-13zM1.5 9.5h4l1 1.5h3l1-1.5h4",
  folder: "M1.5 4V13h13V5.5H7.8L6.3 3.5H2z",
  chevron: "M6 4l4 4-4 4",
  gear: "M8 5.6a2.4 2.4 0 1 0 0 4.8 2.4 2.4 0 0 0 0-4.8zM8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1",
};

function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg class={`icon icon-${name}`} viewBox="0 0 16 16" width={16} height={16} aria-hidden="true">
      <path
        d={ICONS[name]}
        fill="none"
        stroke="currentColor"
        stroke-width={1.4}
        stroke-linejoin="round"
        stroke-linecap="round"
      />
    </svg>
  );
}

export interface CategoryNode {
  id: string;
  title: string;
  children: { id: string; title: string }[];
}

interface Props {
  query: string;
  onQuery(q: string): void;
  searchRef: RefObject<HTMLInputElement>;
  view: View;
  onView(v: View): void;
  total: number;
  /** number of bookmarks marked as favorites */
  favoriteCount?: number;
  /** bookmark count per folder id, subfolders included */
  counts: Map<string, number>;
  inboxId: string | undefined;
  categories: CategoryNode[];
  /** "Other bookmarks" / "Mobile bookmarks" when they contain bookmarks */
  extraRoots: { id: string; title: string }[];
  /** the bookmarks bar, when bookmarks sit directly in it; count = those direct bookmarks */
  barRoot?: { id: string; title: string; count: number } | undefined;
  /** raw drag payload; the App validates it against the current in-page drag */
  onDropPayload(raw: string, folderId: string): void;
  onOpenWizard(): void;
  onOpenSettings(): void;
}

const EXPANDED_KEY = "b5.expanded";

/** Expanded folder ids from localStorage; anything that is not an array of strings is ignored. */
export function storedExpanded(): string[] {
  const v = readStored<unknown>(EXPANDED_KEY, []);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

export function Sidebar(p: Props) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(storedExpanded()));
  const [dropId, setDropId] = useState<string | null>(null);

  const toggle = (id: string): void => {
    const next = new Set(expanded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setExpanded(next);
    writeStored(EXPANDED_KEY, [...next]);
  };

  const isView = (v: View): boolean =>
    v.kind === p.view.kind && (v.kind !== "category" || (p.view.kind === "category" && p.view.folderId === v.folderId));

  const dropProps = (folderId: string | undefined) =>
    folderId === undefined
      ? {}
      : {
          onDragOver: (e: DragEvent) => {
            if (!e.dataTransfer?.types.includes(DRAG_MIME)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            if (dropId !== folderId) setDropId(folderId);
          },
          onDragLeave: () => setDropId((cur) => (cur === folderId ? null : cur)),
          onDrop: (e: DragEvent) => {
            setDropId(null);
            const raw = e.dataTransfer?.getData(DRAG_MIME);
            if (!raw) return;
            e.preventDefault();
            p.onDropPayload(raw, folderId);
          },
        };

  const item = (
    v: View,
    icon: keyof typeof ICONS,
    label: string,
    count: number | undefined,
    folderId?: string,
    extra?: ComponentChildren,
    depth = 0,
  ) => {
    const key = v.kind === "category" ? `c${v.folderId}` : v.kind;
    return (
      <li key={key}>
        <div
          class={`nav-item depth-${depth}${isView(v) ? " active" : ""}${folderId && dropId === folderId ? " drop" : ""}`}
          role="button"
          tabIndex={0}
          aria-current={isView(v) ? "page" : undefined}
          onClick={() => p.onView(v)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              e.stopPropagation();
              p.onView(v);
            }
          }}
          {...dropProps(folderId)}
        >
          {extra}
          <Icon name={icon} />
          <span class="nav-label">{label}</span>
          {count !== undefined && <span class="nav-count">{count}</span>}
        </div>
      </li>
    );
  };

  return (
    <aside class="sidebar">
      <div class="search">
        <Icon name="search" />
        <input
          ref={p.searchRef}
          type="search"
          placeholder={t("searchPlaceholder")}
          aria-label={t("searchPlaceholder")}
          value={p.query}
          onInput={(e) => p.onQuery(e.currentTarget.value)}
          spellcheck={false}
        />
      </div>
      <nav class="nav">
        <ul>
          {item({ kind: "favorites" }, "star", t("viewFavorites"), p.favoriteCount ?? 0)}
          {item({ kind: "frequent" }, "trend", t("viewFrequent"), undefined)}
          {item({ kind: "recent" }, "clock", t("viewRecent"), undefined)}
          {item({ kind: "all" }, "all", t("viewAll"), p.total)}
          {item({ kind: "inbox" }, "inbox", t("viewInbox"), p.inboxId ? (p.counts.get(p.inboxId) ?? 0) : 0, p.inboxId)}
        </ul>
        {p.categories.length > 0 && (
          <>
            <div class="nav-heading">{t("categories")}</div>
            <ul>
              {p.categories.map((c) => {
                const open = expanded.has(c.id);
                const caret =
                  c.children.length > 0 ? (
                    <span
                      class={`caret${open ? " open" : ""}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggle(c.id);
                      }}
                    >
                      <Icon name="chevron" />
                    </span>
                  ) : (
                    <span class="caret-space" />
                  );
                return [
                  item({ kind: "category", folderId: c.id }, "folder", c.title, p.counts.get(c.id) ?? 0, c.id, caret),
                  ...(open
                    ? c.children.map((s) =>
                        item(
                          { kind: "category", folderId: s.id },
                          "folder",
                          s.title,
                          p.counts.get(s.id) ?? 0,
                          s.id,
                          <span class="caret-space" />,
                          1,
                        ),
                      )
                    : []),
                ];
              })}
            </ul>
          </>
        )}
        {(p.barRoot || p.extraRoots.length > 0) && (
          <ul class="nav-roots">
            {p.barRoot && item({ kind: "barRoot" }, "folder", p.barRoot.title, p.barRoot.count, p.barRoot.id)}
            {p.extraRoots.map((r) =>
              item({ kind: "category", folderId: r.id }, "folder", r.title, p.counts.get(r.id) ?? 0, r.id),
            )}
          </ul>
        )}
      </nav>
      <footer class="sidebar-foot">
        <button type="button" class="btn small" onClick={p.onOpenWizard}>
          {t("wizardOpen")}
        </button>
        <button
          type="button"
          class="btn small icon-btn"
          onClick={p.onOpenSettings}
          title={t("settingsTitle")}
          aria-label={t("settingsTitle")}
        >
          <Icon name="gear" />
        </button>
      </footer>
    </aside>
  );
}
