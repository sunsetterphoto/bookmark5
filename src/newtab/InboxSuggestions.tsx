import { useEffect, useMemo, useState } from "preact/hooks";
import {
  createRuntimeClassifier,
  parseSuggestions,
  suggestionKey,
  topSuggestions,
  type Suggestion,
} from "../lib/autosort";
import { chromeBookmarksApi } from "../lib/bookmarks-api";
import { embed, getVectors } from "../lib/embed-client";
import { readSettingsStrict } from "../lib/settings";
import { moveBookmarks } from "./browser";
import { CardGrid } from "./CardGrid";
import { t } from "./i18n";
import { ItemList, type RowHandlers } from "./ItemList";
import type { Row } from "./state";

interface Props {
  rows: Row[];
  selected: Set<string>;
  focusId: string | null;
  handlers: RowHandlers;
  /** top-level category folders (Eingang excluded) */
  categories: { id: string; title: string }[];
  /** "cards": render as cards (suggestions under each card); default list */
  layout?: "list" | "cards";
  /** column count of the cards layout */
  onColumns?(n: number): void;
}

const api = chromeBookmarksApi;

/** Suggestions that were never stored (e.g. bookmarks put into Eingang by the rebuild) are computed here. */
async function computeSuggestions(
  rows: Row[],
  onOne: (norm: string, s: Suggestion[]) => void,
  cancelled: () => boolean,
): Promise<void> {
  const classifier = createRuntimeClassifier({
    api,
    settings: () => readSettingsStrict(api),
    getVectors: (entries) => getVectors(entries),
    embed,
  });
  for (const r of rows) {
    if (cancelled()) return;
    try {
      const s = topSuggestions((await classifier.classify(r.id)).ranked);
      await chrome.storage.local.set({ [suggestionKey(r.norm)]: s });
      onOne(r.norm, s);
    } catch (e) {
      console.warn("Bookmark5: suggestion failed", r.url, e);
    }
  }
}

/**
 * Eingang view: `rows` may be filtered, so nothing is pruned here; the service worker drops suggestions
 * when a bookmark is removed or leaves Eingang. Every row gets up to 3 one-click buttons that move it into the suggested category. */
export function InboxSuggestions({ rows, selected, focusId, handlers, categories, layout, onColumns }: Props) {
  const [sugg, setSugg] = useState<Map<string, Suggestion[]>>(new Map());
  const folderByName = useMemo(() => new Map(categories.map((c) => [c.title, c.id])), [categories]);
  const rowsKey = rows.map((r) => `${r.id} ${r.norm}`).join("\n");

  useEffect(() => {
    let cancelled = false;
    const map = new Map<string, Suggestion[]>();
    (async () => {
      const keys = rows.map((r) => suggestionKey(r.norm));
      const stored = keys.length > 0 ? await chrome.storage.local.get(keys) : {};
      const missing: Row[] = [];
      for (const r of rows) {
        const s = parseSuggestions(stored[suggestionKey(r.norm)]);
        if (s) map.set(r.norm, s);
        else missing.push(r);
      }
      if (cancelled) return;
      setSugg(new Map(map));
      await computeSuggestions(
        missing,
        (norm, s) => {
          map.set(norm, s);
          if (!cancelled) setSugg(new Map(map));
        },
        () => cancelled,
      );
    })().catch((e: unknown) => console.warn("Bookmark5: loading suggestions failed", e));
    return () => {
      cancelled = true;
    };
  }, [rowsKey]);

  const accept = (row: Row, folderId: string): void => {
    void moveBookmarks([row.id], folderId).then(() =>
      chrome.storage.local.remove(suggestionKey(row.norm)).catch((e: unknown) => console.warn("Bookmark5:", e)),
    );
  };

  const extra = (row: Row) => {
    const list = (sugg.get(row.norm) ?? []).filter((s) => folderByName.has(s.category));
    return (
      <span class="suggest" onClick={(e) => e.stopPropagation()} onDblClick={(e) => e.stopPropagation()}>
        {list.map((s) => (
          <button
            key={s.category}
            type="button"
            class="btn small suggest-btn"
            title={t("suggestMoveTo", s.category)}
            onClick={() => accept(row, folderByName.get(s.category)!)}
          >
            {s.category}
          </button>
        ))}
      </span>
    );
  };

  return layout === "cards" ? (
    <CardGrid
      rows={rows}
      selected={selected}
      focusId={focusId}
      handlers={handlers}
      onColumns={onColumns ?? noop}
      extra={extra}
    />
  ) : (
    <ItemList rows={rows} selected={selected} focusId={focusId} handlers={handlers} extra={extra} />
  );
}

function noop(): void {
  /* column count not needed */
}
