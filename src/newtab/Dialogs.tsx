import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "./i18n";

export function Modal({
  title,
  onCancel,
  children,
  wide,
}: {
  title: string;
  onCancel(): void;
  children: ComponentChildren;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      class={`modal${wide ? " wide" : ""}`}
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
    >
      <h2 class="modal-title">{title}</h2>
      {children}
    </dialog>
  );
}

/** Titles shown in the delete confirmation; the rest is summarised as "and N more". */
export const DELETE_PREVIEW = 5;

export function ConfirmDelete({ titles, onConfirm, onCancel }: { titles: string[]; onConfirm(): void; onCancel(): void }) {
  const shown = titles.slice(0, DELETE_PREVIEW);
  const more = titles.length - shown.length;
  return (
    <Modal title={t("deleteTitle")} onCancel={onCancel}>
      <p class="modal-body">{t("deleteBody", titles.length)}</p>
      <ul class="modal-list delete-list">
        {shown.map((title, i) => (
          <li key={i} class="modal-list-item" title={title}>
            {title}
          </li>
        ))}
        {more > 0 && <li class="muted">{t("deleteMore", more)}</li>}
      </ul>
      <div class="modal-actions">
        <button type="button" class="btn" onClick={onCancel} autofocus>
          {t("actionCancel")}
        </button>
        <button type="button" class="btn danger" onClick={onConfirm}>
          {t("actionDelete")}
        </button>
      </div>
    </Modal>
  );
}

export interface FolderOption {
  id: string;
  label: string;
  depth: number;
}

export function MoveDialog({
  count,
  folders,
  onMove,
  onCancel,
}: {
  count: number;
  folders: FolderOption[];
  onMove(folderId: string): void;
  onCancel(): void;
}) {
  const [target, setTarget] = useState(folders[0]?.id ?? "");
  return (
    <Modal title={t("moveTitle", count)} onCancel={onCancel}>
      <label class="field">
        <span class="field-label">{t("moveTarget")}</span>
        <select value={target} onChange={(e) => setTarget(e.currentTarget.value)} autofocus>
          {folders.map((f) => (
            <option key={f.id} value={f.id}>
              {"    ".repeat(f.depth) + f.label}
            </option>
          ))}
        </select>
      </label>
      <div class="modal-actions">
        <button type="button" class="btn" onClick={onCancel}>
          {t("actionCancel")}
        </button>
        <button type="button" class="btn primary" disabled={!target} onClick={() => onMove(target)}>
          {t("actionMove")}
        </button>
      </div>
    </Modal>
  );
}
