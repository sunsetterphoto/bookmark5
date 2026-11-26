import { useRef } from "preact/hooks";
import { faviconUrl } from "./browser";
import { formatDate, t } from "./i18n";
import { tileProps, useGridColumns, type GridProps } from "./IconGrid";
import { Star } from "./Star";

/** Cards layout: favicon, two-line title, domain, added date and clicks, ~260 px cards. */
export function CardGrid(props: GridProps) {
  const { rows, onColumns, extra } = props;
  const ref = useRef<HTMLUListElement>(null);
  useGridColumns(ref, rows.length, onColumns);
  return (
    <ul class="tile-grid card-grid" role="listbox" ref={ref}>
      {rows.map((r) => (
        <li key={r.id} {...tileProps(r, "card", props)} title={r.url}>
          <img
            class="card-icon"
            src={faviconUrl(r.url, 32)}
            width={32}
            height={32}
            loading="lazy"
            alt=""
            draggable={false}
          />
          <div class="card-body">
            <span class="card-head">
              <span class="card-title">{r.title || r.domain}</span>
              {props.handlers.onToggleFavorite && (
                <Star tabbable={false} on={r.favorite} onToggle={() => props.handlers.onToggleFavorite?.(r)} />
              )}
            </span>
            <span class="card-domain">{r.domain}</span>
            <span class="card-meta">
              <span title={t("detailAdded")}>{formatDate(r.added)}</span>
              <span class={r.clicks ? "" : "zero"} title={t("detailClicks")}>
                {t("detailClicksValue", r.clicks)}
              </span>
            </span>
            {extra?.(r)}
          </div>
        </li>
      ))}
    </ul>
  );
}
