import { useEffect, useRef, useState } from "preact/hooks";
import { buildPreviewRule, previewMode } from "../lib/preview-rules";
import { faviconUrl, openUrl } from "./browser";
import { formatDate, t } from "./i18n";
import { Star } from "./Star";
import type { Row } from "./state";

export const PREVIEW_TIMEOUT_MS = 4000;

function Head({ row, size, onToggleFavorite }: { row: Row; size: 32 | 64; onToggleFavorite?: (() => void) | undefined }) {
  return (
    <div class="detail-head">
      <img class={size === 64 ? "favicon-xl" : "favicon-lg"} src={faviconUrl(row.url, size === 64 ? 64 : 32)} width={size} height={size} alt="" />
      <div class="detail-titles">
        <div class="detail-title-row">
          <h2 class="detail-title">{row.title}</h2>
          {onToggleFavorite && <Star on={row.favorite} onToggle={onToggleFavorite} />}
        </div>
        <div class="detail-domain">{row.domain || row.url}</div>
      </div>
    </div>
  );
}

const RULE_ID = 1000 + Math.floor(Math.random() * 998000);

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

function removeRule(): Promise<void> {
  return chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [RULE_ID] }).catch(() => undefined);
}

/**
 * Live iframe. Installs the host-scoped header rule first, then mounts the iframe (credentialless is set
 * before src). Reports failure when `load` has not fired within the timeout. Remounted per row via key.
 */
function LiveFrame({ row, onFail }: { row: Row; onFail: () => void }) {
  const [ready, setReady] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const failRef = useRef(onFail);
  failRef.current = onFail;

  useEffect(() => {
    let alive = true;
    chrome.declarativeNetRequest
      .updateSessionRules({
        removeRuleIds: [RULE_ID],
        addRules: [buildPreviewRule(chrome.runtime.id, hostOf(row.url), RULE_ID)],
      })
      .then(() => alive && setReady(true))
      .catch(() => alive && failRef.current());
    const onHide = (): void => void removeRule();
    window.addEventListener("pagehide", onHide);
    return () => {
      alive = false;
      window.removeEventListener("pagehide", onHide);
      void removeRule();
    };
  }, [row.url]);

  useEffect(() => {
    if (!ready || loaded) return;
    const timer = setTimeout(() => failRef.current(), PREVIEW_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [ready, loaded]);

  if (!ready) return null;
  return (
    <iframe
      class="preview-frame"
      title={row.title}
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
      referrerpolicy="no-referrer"
      ref={(el) => {
        // Preact would set an empty-string `credentialless` as a (false) DOM property, so set the attribute
        // by hand and only then start the load by assigning src.
        if (el && !el.hasAttribute("src")) {
          el.setAttribute("credentialless", "");
          el.setAttribute("src", row.url);
        }
      }}
      onLoad={(e) => {
        // Ignore the initial about:blank load fired before src is assigned.
        if ((e.currentTarget as HTMLIFrameElement).hasAttribute("src")) setLoaded(true);
      }}
    />
  );
}

interface PreviewProps {
  onChangeCategory?: (() => void) | undefined;
  onToggleFavorite?: (() => void) | undefined;
}

function PreviewBody({ row, onChangeCategory, onToggleFavorite }: PreviewProps & { row: Row }) {
  const [failed, setFailed] = useState(false);
  const live = previewMode(row.url) === "iframe" && !failed;
  return (
    <div class={live ? "detail with-frame" : "detail"}>
      {live && <LiveFrame row={row} onFail={() => setFailed(true)} />}
      <Head row={row} size={live ? 32 : 64} onToggleFavorite={onToggleFavorite} />
      <div class="detail-url" title={row.url}>
        {row.url}
      </div>
      <dl class="detail-meta">
        <dt>{t("detailAdded")}</dt>
        <dd>{formatDate(row.added)}</dd>
        <dt>{t("detailClicks")}</dt>
        <dd>{t("detailClicksValue", row.clicks)}</dd>
        <dt>{t("detailLastVisit")}</dt>
        <dd>{row.lastVisit ? formatDate(row.lastVisit) : t("never")}</dd>
      </dl>
      <div class="detail-actions">
        <button type="button" class="btn primary" onClick={() => openUrl(row.url, false)}>
          {t("actionOpen")}
        </button>
        <button type="button" class="btn" onClick={() => openUrl(row.url, true)}>
          {t("actionNewTab")}
        </button>
        {onChangeCategory && (
          <button type="button" class="btn" onClick={onChangeCategory}>
            {t("actionChangeCategory")}
          </button>
        )}
      </div>
    </div>
  );
}

/** Right pane body. `key` guarantees the old iframe unmounts and failure/timer state resets on row change. */
export function Preview({ row, onChangeCategory, onToggleFavorite }: PreviewProps & { row: Row | null }) {
  if (!row) {
    return (
      <div class="detail empty">
        <p class="muted">{t("noSelection")}</p>
      </div>
    );
  }
  return (
    <PreviewBody key={row.id} row={row} onChangeCategory={onChangeCategory} onToggleFavorite={onToggleFavorite} />
  );
}
