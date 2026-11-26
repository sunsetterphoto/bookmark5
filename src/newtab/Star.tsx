import { t } from "./i18n";

const stop = (e: Event): void => e.stopPropagation();

/**
 * Favorite toggle. A real button; row stars are left out of the Tab order (`tabbable={false}`, the "f" key
 * toggles the focused row instead), the preview star stays tabbable. It stops click,
 * double click, middle click and mouse down, so it never selects, opens or drags its row.
 */
export function Star({ on, onToggle, tabbable = true }: { on: boolean; onToggle(): void; tabbable?: boolean }) {
  const label = t(on ? "favRemove" : "favAdd");
  return (
    <button
      type="button"
      class={`star${on ? " on" : ""}`}
      aria-pressed={on}
      tabIndex={tabbable ? undefined : -1}
      aria-label={label}
      title={label}
      draggable={false}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      onDblClick={stop}
      onAuxClick={stop}
      onMouseDown={stop}
      onDragStart={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <svg viewBox="0 0 16 16" width={14} height={14} aria-hidden="true">
        <path
          d="M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z"
          stroke="currentColor"
          stroke-width={1.3}
          stroke-linejoin="round"
        />
      </svg>
    </button>
  );
}
