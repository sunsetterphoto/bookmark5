import type { ComponentChildren, RefObject } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { faviconUrl } from "./browser";
import { preventMiddleDown, type RowHandlers } from "./ItemList";
import { Star } from "./Star";
import type { Row } from "./state";

export interface GridProps {
  rows: Row[];
  selected: Set<string>;
  focusId: string | null;
  handlers: RowHandlers;
  /** rendered column count, for ←/→/↑/↓ */
  onColumns(n: number): void;
  /** extra content at the end of each tile (inbox suggestions) */
  extra?: (row: Row) => ComponentChildren;
}

/** Number of tiles in the first rendered row (all tiles share the first one's offsetTop). */
export function countColumns(grid: HTMLElement): number {
  const first = grid.firstElementChild as HTMLElement | null;
  if (!first) return 1;
  const top = first.offsetTop;
  let n = 0;
  for (let el: Element | null = first; el; el = el.nextElementSibling) {
    if ((el as HTMLElement).offsetTop !== top) break;
    n++;
  }
  return Math.max(1, n);
}

/** Reports the grid's column count now and whenever the grid is resized. */
export function useGridColumns(ref: RefObject<HTMLElement>, count: number, onColumns: (n: number) => void): void {
  const cb = useRef(onColumns);
  cb.current = onColumns;
  useLayoutEffect(() => {
    const grid = ref.current;
    if (!grid) return;
    const report = (): void => cb.current(countColumns(grid));
    report();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(report);
    ro.observe(grid);
    return () => ro.disconnect();
  }, [ref, count]);
}

/** Shared tile attributes and event wiring of IconGrid and CardGrid. */
export function tileProps(r: Row, cls: string, { selected, focusId, handlers }: GridProps) {
  const sel = selected.has(r.id);
  return {
    "data-id": r.id,
    role: "option" as const,
    "aria-selected": sel,
    class: `${cls}${sel ? " selected" : ""}${focusId === r.id ? " focused" : ""}`,
    draggable: true,
    onClick: (e: MouseEvent) => handlers.onClick(e, r),
    onDblClick: () => handlers.onDblClick(r),
    onMouseDown: preventMiddleDown,
    onAuxClick: (e: MouseEvent) => handlers.onAuxClick(e, r),
    onDragStart: (e: DragEvent) => handlers.onDragStart(e, r),
    onDragEnd: handlers.onDragEnd,
  };
}

/** Icons layout: 32 px favicon above a two-line title, ~110 px tiles. */
export function IconGrid(props: GridProps) {
  const { rows, onColumns, extra } = props;
  const ref = useRef<HTMLUListElement>(null);
  useGridColumns(ref, rows.length, onColumns);
  return (
    <ul class="tile-grid icon-grid" role="listbox" ref={ref}>
      {rows.map((r) => (
        <li key={r.id} {...tileProps(r, "tile", props)} title={`${r.title}\n${r.domain}`}>
          <img
            class="tile-icon"
            src={faviconUrl(r.url, 32)}
            width={32}
            height={32}
            loading="lazy"
            alt=""
            draggable={false}
          />
          <span class="tile-title">{r.title || r.domain}</span>
          {props.handlers.onToggleFavorite && (
            <span class="tile-star">
              <Star tabbable={false} on={r.favorite} onToggle={() => props.handlers.onToggleFavorite?.(r)} />
            </span>
          )}
          {extra?.(r)}
        </li>
      ))}
    </ul>
  );
}
