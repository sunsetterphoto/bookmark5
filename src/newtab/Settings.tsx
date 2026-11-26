import { useEffect, useState } from "preact/hooks";
import { chromeBookmarksApi } from "../lib/bookmarks-api";
import { MODEL_STATUS_KEY } from "../lib/embed-client";
import { DEVICE_LABEL_KEY, findSettingsBookmark, getDeviceLabel, readSettings, updateSettings, type Settings } from "../lib/settings";
import { INBOX_TITLE } from "../lib/types";
import { readStored, writeStored } from "./browser";
import { Modal } from "./Dialogs";
import { t } from "./i18n";
import { START_VIEWS, validateStartView, type StartView } from "./state";

/** localStorage key of the per-device start view */
export const START_VIEW_KEY = "b5.startView";

const START_VIEW_LABELS: Record<StartView, string> = {
  favorites: "startViewFavorites",
  frequent: "startViewFrequent",
  recent: "startViewRecent",
  all: "startViewAll",
  last: "startViewLast",
};

const api = chromeBookmarksApi;
export const THRESHOLD_MIN = 0.3;
export const THRESHOLD_MAX = 0.95;
export const THRESHOLD_STEP = 0.05;

type ModelState = "ready" | "error" | "unknown";
type Status = { ok: boolean; text: string } | null;

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const clamp = (v: number): number => Math.min(THRESHOLD_MAX, Math.max(THRESHOLD_MIN, v));

/** Settings dialog: device label, auto-sort threshold, category descriptions, model status, rebuild assistant. */
export function SettingsDialog({ onClose, onOpenWizard }: { onClose(): void; onOpenWizard(): void }) {
  const [label, setLabel] = useState("");
  const [startView, setStartView] = useState<StartView>(() => validateStartView(readStored<unknown>(START_VIEW_KEY, null)));
  const [settings, setSettings] = useState<Settings | null>(null);
  const [threshold, setThreshold] = useState(0.5);
  const [descs, setDescs] = useState<Record<string, string>>({});
  const [model, setModel] = useState<ModelState>("unknown");
  const [status, setStatus] = useState<Status>(null);
  /** false while no settings bookmark exists: the rebuild assistant creates it */
  const [exists, setExists] = useState<boolean | null>(null);

  useEffect(() => {
    void getDeviceLabel().then(setLabel);
    findSettingsBookmark(api).then(
      (bm) => setExists(!!bm),
      () => setExists(null),
    );
    void readSettings(api).then((s) => {
      setSettings(s);
      setThreshold(clamp(s.autoThreshold));
      setDescs(Object.fromEntries(s.categories.map((c) => [c.name, c.description])));
    });
    chrome.storage.local.get(MODEL_STATUS_KEY).then(
      (r) => {
        const v = r[MODEL_STATUS_KEY];
        setModel(v === "ready" || v === "error" ? v : "unknown");
      },
      () => setModel("unknown"),
    );
  }, []);

  /** Read the shared settings fresh (strict: never overwrite them with defaults after an API error), change, write. */
  const save = async (change: (s: Settings) => Settings): Promise<void> => {
    try {
      const next = await updateSettings(api, change);
      if (next) setSettings(next);
      setExists(true);
      setStatus({ ok: true, text: t("settingsSaved") });
    } catch (e) {
      setStatus({ ok: false, text: t("settingsSaveError", errText(e)) });
    }
  };

  const saveLabel = (): void => {
    chrome.storage.local
      .set({ [DEVICE_LABEL_KEY]: label.trim() })
      .then(() => setStatus({ ok: true, text: t("settingsSaved") }))
      .catch((e: unknown) => setStatus({ ok: false, text: t("settingsSaveError", errText(e)) }));
  };

  const categories = (settings?.categories ?? []).filter((c) => c.name !== INBOX_TITLE);
  const editable = !!settings && exists === true;

  return (
    <Modal title={t("settingsTitle")} onCancel={onClose} wide>
      <div class="settings">
        <label class="field">
          <span class="field-label">{t("settingsDeviceLabel")}</span>
          <input
            class="wz-input"
            value={label}
            maxLength={40}
            placeholder={t("settingsDeviceLabelPlaceholder")}
            onInput={(e) => setLabel(e.currentTarget.value)}
            onBlur={saveLabel}
            onKeyDown={(e) => e.key === "Enter" && saveLabel()}
          />
          <span class="muted small">{t("settingsDeviceLabelHint")}</span>
        </label>

        <label class="field">
          <span class="field-label">{t("settingsStartView")}</span>
          <select
            class="wz-input start-view"
            value={startView}
            onChange={(e) => {
              const v = validateStartView(e.currentTarget.value);
              setStartView(v);
              writeStored(START_VIEW_KEY, v);
            }}
          >
            {START_VIEWS.map((v) => (
              <option key={v} value={v}>
                {t(START_VIEW_LABELS[v])}
              </option>
            ))}
          </select>
          <span class="muted small">{t("settingsStartViewHint")}</span>
        </label>

        <label class="field">
          <span class="field-label">{t("settingsThreshold", threshold.toFixed(2))}</span>
          <input
            type="range"
            min={THRESHOLD_MIN}
            max={THRESHOLD_MAX}
            step={THRESHOLD_STEP}
            value={threshold}
            disabled={!editable}
            onInput={(e) => setThreshold(Number(e.currentTarget.value))}
            onChange={(e) => {
              const v = clamp(Number(e.currentTarget.value));
              void save((s) => ({ ...s, autoThreshold: v }));
            }}
          />
          <span class="muted small">{t("settingsThresholdHint")}</span>
          {exists === false && <span class="settings-notice settings-needs-rebuild">{t("settingsNeedsRebuild")}</span>}
        </label>

        <div class="field">
          <span class="field-label">{t("settingsDescriptions")}</span>
          {categories.length === 0 ? (
            <span class="muted">{t("settingsNoCategories")}</span>
          ) : (
            <>
              <div class="settings-descs">
                {categories.map((c) => (
                  <label key={c.name} class="settings-desc">
                    <span>{c.name}</span>
                    <textarea
                      class="wz-input"
                      rows={2}
                      disabled={!editable}
                      value={descs[c.name] ?? ""}
                      onInput={(e) => setDescs({ ...descs, [c.name]: e.currentTarget.value })}
                    />
                  </label>
                ))}
              </div>
              <div>
                <button
                  type="button"
                  class="btn small"
                  disabled={!editable}
                  onClick={() =>
                    void save((s) => ({
                      ...s,
                      categories: s.categories.map((c) =>
                        descs[c.name] !== undefined ? { ...c, description: descs[c.name]!.trim() } : c,
                      ),
                    }))
                  }
                >
                  {t("settingsSaveDescriptions")}
                </button>
              </div>
            </>
          )}
        </div>

        <div class="field">
          <span class="field-label">{t("settingsModel")}</span>
          {model === "error" ? (
            <span class="settings-notice">{t("settingsModelError")}</span>
          ) : (
            <span class="muted">{t(model === "ready" ? "settingsModelReady" : "settingsModelUnknown")}</span>
          )}
        </div>

        {status && <p class={status.ok ? "wz-ok" : "wz-error"}>{status.text}</p>}
      </div>
      <div class="modal-actions">
        <button
          type="button"
          class="btn"
          onClick={() => {
            onClose();
            onOpenWizard();
          }}
        >
          {t("wizardOpen")}
        </button>
        <button type="button" class="btn primary" onClick={onClose}>
          {t("wizardClose")}
        </button>
      </div>
    </Modal>
  );
}
