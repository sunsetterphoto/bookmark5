import { t } from "./i18n";
import { LAYOUTS, type Layout } from "./state";

const PATHS: Record<Layout, string> = {
  details: "M2.5 3h11v10h-11zM2.5 6.3h11M2.5 9.7h11M6 3v10",
  list: "M6 4h7.5M6 8h7.5M6 12h7.5M2.5 4h.01M2.5 8h.01M2.5 12h.01",
  icons: "M2.5 2.5h4v4h-4zM9.5 2.5h4v4h-4zM2.5 9.5h4v4h-4zM9.5 9.5h4v4h-4z",
  cards: "M2 2.5h12v4.5H2zM2 9h12v4.5H2z",
};

const LABELS: Record<Layout, string> = {
  details: "layoutDetails",
  list: "layoutList",
  icons: "layoutIcons",
  cards: "layoutCards",
};

/** Segmented control in the center header: Details · List · Icons · Cards. */
export function LayoutSwitcher({ value, onChange }: { value: Layout; onChange(l: Layout): void }) {
  return (
    <div class="layout-switch" role="group" aria-label={t("layoutGroup")}>
      {LAYOUTS.map((l) => (
        <button
          key={l}
          type="button"
          class={`layout-btn${l === value ? " active" : ""}`}
          aria-pressed={l === value}
          aria-label={t(LABELS[l])}
          title={t(LABELS[l])}
          onClick={() => onChange(l)}
        >
          <svg class="icon" viewBox="0 0 16 16" width={16} height={16} aria-hidden="true">
            <path
              d={PATHS[l]}
              fill="none"
              stroke="currentColor"
              stroke-width={1.4}
              stroke-linejoin="round"
              stroke-linecap="round"
            />
          </svg>
        </button>
      ))}
    </div>
  );
}
