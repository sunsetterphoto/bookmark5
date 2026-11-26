import type { ComponentChildren } from "preact";
import { faviconUrl } from "./browser";
import { Star } from "./Star";
import type { Row } from "./state";

export interface RowHandlers {
  onClick(e: MouseEvent, row: Row): void;
  onDblClick(row: Row): void;
  onAuxClick(e: MouseEvent, row: Row): void;
  onDragStart(e: DragEvent, row: Row): void;
  onDragEnd(): void;
  /** star clicked; without it no stars are shown */
  onToggleFavorite?(row: Row): void;
}

/** Keeps the middle button from starting autoscroll so auxclick can open a new tab. */
export const preventMiddleDown = (e: MouseEvent): void => {
  if (e.button === 1) e.preventDefault();
};

interface Props {
  rows: Row[];
  selected: Set<string>;
  focusId: string | null;
  handlers: RowHandlers;
  /** extra cell at the end of each row (inbox suggestions) */
  extra?: (row: Row) => ComponentChildren;
}

export function ItemList({ rows, selected, focusId, handlers, extra }: Props) {
  return (
    <ul class="item-list" role="listbox">
      {rows.map((r) => (
        <li
          key={r.id}
          data-id={r.id}
          role="option"
          aria-selected={selected.has(r.id)}
          class={`item${handlers.onToggleFavorite ? " with-star" : ""}${extra ? " with-extra" : ""}${selected.has(r.id) ? " selected" : ""}${focusId === r.id ? " focused" : ""}`}
          draggable
          title={r.url}
          onClick={(e) => handlers.onClick(e, r)}
          onDblClick={() => handlers.onDblClick(r)}
          onMouseDown={preventMiddleDown}
          onAuxClick={(e) => handlers.onAuxClick(e, r)}
          onDragStart={(e) => handlers.onDragStart(e, r)}
          onDragEnd={handlers.onDragEnd}
        >
          {handlers.onToggleFavorite && <Star tabbable={false} on={r.favorite} onToggle={() => handlers.onToggleFavorite?.(r)} />}
          <img class="favicon" src={faviconUrl(r.url)} width={16} height={16} loading="lazy" alt="" draggable={false} />
          <span class="item-title">{r.title}</span>
          <span class="item-domain">{r.domain}</span>
          <span class={`item-clicks${r.clicks ? "" : " zero"}`}>{r.clicks}</span>
          {extra?.(r)}
        </li>
      ))}
    </ul>
  );
}
