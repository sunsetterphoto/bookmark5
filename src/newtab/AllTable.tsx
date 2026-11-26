import { useState } from "preact/hooks";
import { readStored, writeStored } from "./browser";
import { formatDate, t } from "./i18n";
import { preventMiddleDown, type RowHandlers } from "./ItemList";
import { Star } from "./Star";
import type { Row, SortDir, SortKey } from "./state";

interface Col {
  key: SortKey;
  label: string;
  /** default width in px; null = takes the remaining space */
  width: number | null;
  num?: boolean;
}

const COLS: Col[] = [
  { key: "title", label: "colTitle", width: null },
  { key: "domain", label: "colDomain", width: 150 },
  { key: "category", label: "colCategory", width: 120 },
  { key: "added", label: "colAdded", width: 100, num: true },
  { key: "clicks", label: "colClicks", width: 64, num: true },
  { key: "lastVisit", label: "colLastVisit", width: 120, num: true },
  { key: "oldPath", label: "colPath", width: 180 },
];

const WIDTHS_KEY = "b5.colWidths";
const MIN_COL = 48;
const MIN_TITLE = 180;
/** width of the star column (first, not sortable, not resizable) */
const STAR_COL = 40;

/** Numbers and dates start descending (most first), text ascending. */
export const defaultDir = (key: SortKey): SortDir => (COLS.find((c) => c.key === key)?.num ? "desc" : "asc");

interface Props {
  rows: Row[];
  selected: Set<string>;
  focusId: string | null;
  sort: { key: SortKey; dir: SortDir };
  onSort(key: SortKey): void;
  handlers: RowHandlers;
}

export function AllTable({ rows, selected, focusId, sort, onSort, handlers }: Props) {
  const [widths, setWidths] = useState<Record<string, number>>(() => readStored(WIDTHS_KEY, {}));
  const widthOf = (c: Col): number | null => (c.width === null ? null : (widths[c.key] ?? c.width));
  const withStar = !!handlers.onToggleFavorite;
  const minWidth = COLS.reduce((sum, c) => sum + (widthOf(c) ?? MIN_TITLE), withStar ? STAR_COL : 0);

  const startResize = (e: PointerEvent, c: Col): void => {
    e.preventDefault();
    e.stopPropagation();
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = widthOf(c) ?? 0;
    let latest = widths;
    const move = (ev: PointerEvent): void => {
      latest = { ...latest, [c.key]: Math.max(MIN_COL, Math.round(startW + ev.clientX - startX)) };
      setWidths(latest);
    };
    const up = (): void => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      writeStored(WIDTHS_KEY, latest);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
  };

  return (
    <table class="all-table" style={{ minWidth: `${minWidth}px` }}>
      <colgroup>
        {withStar && <col class="col-star" style={{ width: `${STAR_COL}px` }} />}
        {COLS.map((c) => {
          const w = widthOf(c);
          return <col key={c.key} style={w === null ? undefined : { width: `${w}px` }} />;
        })}
      </colgroup>
      <thead>
        <tr>
          {withStar && (
            <th class="th-star" aria-label={t("colFavorite")} title={t("colFavorite")}>
              <span class="th-star-mark" aria-hidden="true">
                ★
              </span>
            </th>
          )}
          {COLS.map((c) => {
            const active = sort.key === c.key;
            return (
              <th
                key={c.key}
                class={`${c.num ? "num" : ""}${active ? " sorted" : ""}`}
                aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
                onClick={() => onSort(c.key)}
              >
                <span class="th-label">{t(c.label)}</span>
                <span class="sort-mark" aria-hidden="true">
                  {active ? (sort.dir === "asc" ? "▲" : "▼") : ""}
                </span>
                {c.width !== null && (
                  <span
                    class="col-resize"
                    title={t("resizeHandle")}
                    onPointerDown={(e) => startResize(e, c)}
                    onClick={(e) => e.stopPropagation()}
                  />
                )}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr
            key={r.id}
            data-id={r.id}
            aria-selected={selected.has(r.id)}
            class={`${selected.has(r.id) ? "selected" : ""}${focusId === r.id ? " focused" : ""}`}
            draggable
            onClick={(e) => handlers.onClick(e, r)}
            onDblClick={() => handlers.onDblClick(r)}
            onMouseDown={preventMiddleDown}
            onAuxClick={(e) => handlers.onAuxClick(e, r)}
            onDragStart={(e) => handlers.onDragStart(e, r)}
            onDragEnd={handlers.onDragEnd}
          >
            {withStar && (
              <td class="cell-star">
                <Star tabbable={false} on={r.favorite} onToggle={() => handlers.onToggleFavorite?.(r)} />
              </td>
            )}
            <td class="cell-title" title={r.url}>
              {r.title}
            </td>
            <td>{r.domain}</td>
            <td>{r.category}</td>
            <td class="num">{formatDate(r.added)}</td>
            <td class={`num${r.clicks ? "" : " zero"}`}>{r.clicks}</td>
            <td class="num">{r.lastVisit ? formatDate(r.lastVisit) : "–"}</td>
            <td class="cell-path" title={r.oldPath}>
              {r.oldPath}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
