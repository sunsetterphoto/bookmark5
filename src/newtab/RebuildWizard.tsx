import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  addCategory,
  categoryPaths,
  deleteCategory,
  KEEP_IN_BAR,
  parseAssignment,
  renameCategory,
  setTarget,
  targetOf,
} from "../lib/assignment";
import { downloadBackup, restoreIntoFolder, storeLocalBackup } from "../lib/backup";
import { chromeBookmarksApi } from "../lib/bookmarks-api";
import { rememberOriginalAdded } from "../lib/db";
import { embed, getVectors } from "../lib/embed-client";
import { suggestAssignment, suggestWarnings, type SuggestStats } from "../lib/suggest";
import { withOwnOps } from "../lib/own-ops";
import { findDuplicates } from "../lib/dupes";
import {
  applyRebuildPlan,
  buildRebuildPlan,
  inboxMoveStats,
  rebuildEntries,
  SKIP,
  type RebuildOp,
  type RebuildResult,
} from "../lib/rebuild";
import { acquireLock, getDeviceId, getDeviceLabel, readSettings, readSettingsStrict, releaseLock, updateSettings } from "../lib/settings";
import { INBOX_TITLE, type Assignment, type BookmarkEntry } from "../lib/types";
import { formatDate, t } from "./i18n";

const api = chromeBookmarksApi;
type Step = 1 | 2 | 3 | 4 | 5;
const STEPS: [Step, string][] = [
  [1, "wizardStepBackup"],
  [2, "wizardStepMapping"],
  [3, "wizardStepDuplicates"],
  [4, "wizardStepApply"],
  [5, "wizardStepRestore"],
];

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Display label of a target value. */
function targetLabel(target: string): string {
  if (target === KEEP_IN_BAR) return t("targetBar");
  if (target === INBOX_TITLE) return t("viewInbox");
  return target.replace("/", " › ");
}

const skipReason = (reason: string): string => {
  const key = (Object.keys(SKIP) as (keyof typeof SKIP)[]).find((k) => SKIP[k] === reason);
  return key ? t(`skip_${key}`) : reason;
};

function readFile(input: HTMLInputElement): Promise<string | undefined> {
  const file = input.files?.[0];
  input.value = "";
  return file ? file.text() : Promise.resolve(undefined);
}

/** Full-screen assistant that rebuilds the bookmark tree (spec 6.2). */
export function RebuildWizard({ onClose }: { onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState<Step>(1);
  const [backup, setBackup] = useState<{ state: "idle" | "busy" | "done" | "error"; error?: string }>({ state: "idle" });
  const [assignment, setAssignment] = useState<Assignment | null>(null);
  /** stats of the last "suggest automatically"; null after an import */
  const [suggestStats, setSuggestStats] = useState<SuggestStats | null>(null);
  const [entries, setEntries] = useState<BookmarkEntry[]>([]);
  /** duplicate copies the user unchecked (kept) */
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set());
  const [running, setRunning] = useState(false);
  /** what step 3 last showed; duplicates are only deleted if that is still the current state */
  const [reviewed, setReviewed] = useState<{ entries: BookmarkEntry[]; assignment: Assignment } | null>(null);
  /** random per wizard session, so a second tab of the same profile cannot apply concurrently */
  const [session] = useState(() => crypto.randomUUID());

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  // Fresh entries whenever a step that shows them is opened (the tree may change meanwhile).
  useEffect(() => {
    if (step === 2 || step === 3) {
      api.getTree().then(
        (tree) => setEntries(rebuildEntries(tree)),
        (e: unknown) => console.error("Bookmark5: reading bookmarks failed", e),
      );
    }
  }, [step]);

  const dupes = useMemo(() => {
    if (!assignment) return [];
    return findDuplicates(entries, (e) => {
      const target = targetOf(assignment, e.norm);
      return target === KEEP_IN_BAR ? "" : target;
    });
  }, [entries, assignment]);
  useEffect(() => {
    if (step === 3 && assignment) setReviewed({ entries, assignment });
  }, [step, entries, assignment]);
  const isReviewed = reviewed !== null && reviewed.entries === entries && reviewed.assignment === assignment;
  // Without a review of the current list in step 3, nothing is deleted.
  const confirmed = useMemo(
    () =>
      isReviewed
        ? new Set(dupes.flatMap((g) => g.remove.map((e) => e.id)).filter((id) => !unchecked.has(id)))
        : new Set<string>(),
    [dupes, unchecked, isReviewed],
  );
  const dupeEntries = useMemo(
    () => new Map(dupes.flatMap((g) => [g.keep, ...g.remove]).map((e) => [e.id, e])),
    [dupes],
  );

  const reachable = (s: Step): boolean =>
    !running && (s === 1 || s === 5 || (backup.state === "done" && (s === 2 || assignment !== null)));
  const canNext =
    !running && ((step === 1 && backup.state === "done") || ((step === 2 || step === 3) && assignment !== null));

  const close = (): void => {
    if (!running) onClose();
  };

  return (
    <dialog
      ref={ref}
      class="modal wizard"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header class="wz-head">
        <h2 class="modal-title">{t("wizardOpen")}</h2>
        <ol class="wz-steps">
          {STEPS.map(([s, key]) => (
            <li key={s}>
              <button
                type="button"
                class={`wz-step${s === step ? " active" : ""}`}
                disabled={!reachable(s)}
                onClick={() => setStep(s)}
              >
                <span class="wz-num">{s}</span>
                {t(key)}
              </button>
            </li>
          ))}
        </ol>
        <button type="button" class="btn small" onClick={close} disabled={running}>
          {t("wizardClose")}
        </button>
      </header>
      <div class="wz-body">
        {step === 1 && <BackupStep backup={backup} setBackup={setBackup} />}
        {step === 2 && (
          <MappingStep
            entries={entries}
            assignment={assignment}
            setAssignment={setAssignment}
            suggestStats={suggestStats}
            setSuggestStats={setSuggestStats}
          />
        )}
        {step === 3 && <DupesStep dupes={dupes} unchecked={unchecked} setUnchecked={setUnchecked} />}
        {step === 4 && assignment && (
          <ApplyStep
            assignment={assignment}
            confirmed={confirmed}
            dupesUnreviewed={dupes.length > 0 && !isReviewed}
            dupeEntries={dupeEntries}
            session={session}
            running={running}
            setRunning={setRunning}
            onRestore={() => setStep(5)}
          />
        )}
        {step === 5 && <RestoreStep disabled={running} />}
      </div>
      {step < 4 && (
        <footer class="modal-actions">
          {step > 1 && (
            <button type="button" class="btn" onClick={() => setStep((step - 1) as Step)}>
              {t("wizardBack")}
            </button>
          )}
          <button type="button" class="btn primary" disabled={!canNext} onClick={() => setStep((step + 1) as Step)}>
            {t("wizardNext")}
          </button>
        </footer>
      )}
    </dialog>
  );
}

// ---------- ① backup

function BackupStep({
  backup,
  setBackup,
}: {
  backup: { state: "idle" | "busy" | "done" | "error"; error?: string };
  setBackup(b: { state: "idle" | "busy" | "done" | "error"; error?: string }): void;
}) {
  const run = async (): Promise<void> => {
    setBackup({ state: "busy" });
    try {
      // Done only if both downloads completed and the local copy is stored.
      const tree = await api.getTree();
      await Promise.all([downloadBackup(tree), storeLocalBackup(tree)]);
      setBackup({ state: "done" });
    } catch (e) {
      setBackup({ state: "error", error: errText(e) });
    }
  };
  return (
    <section class="wz-section">
      <p>{t("backupIntro")}</p>
      <button type="button" class="btn primary" onClick={run} disabled={backup.state === "busy"}>
        {backup.state === "busy" ? t("backupBusy") : t("backupButton")}
      </button>
      {backup.state === "done" && <p class="wz-ok">{t("backupDone")}</p>}
      {backup.state === "error" && <p class="wz-error">{t("backupError", backup.error ?? "")}</p>}
    </section>
  );
}

// ---------- ② assignment

interface MapRow {
  id: string;
  norm: string;
  title: string;
  oldPath: string;
  target: string;
  confidence: number;
}

const ROW_H = 30;

function MappingStep({
  entries,
  assignment,
  setAssignment,
  suggestStats,
  setSuggestStats,
}: {
  entries: BookmarkEntry[];
  assignment: Assignment | null;
  setAssignment(a: Assignment): void;
  suggestStats: SuggestStats | null;
  setSuggestStats(s: SuggestStats | null): void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [threshold, setThreshold] = useState(1);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState("");
  /** progress of "suggest automatically" while it runs */
  const [suggesting, setSuggesting] = useState<[number, number] | null>(null);

  const onSuggest = async (): Promise<void> => {
    setSuggesting([0, 0]);
    setError(null);
    try {
      const [tree, settings] = await Promise.all([api.getTree(), readSettingsStrict(api)]);
      const r = await suggestAssignment(tree, settings, { getVectors: (es) => getVectors(es), embed }, (done, total) =>
        setSuggesting([done, total]),
      );
      setSelected(new Set());
      setAssignment(r.assignment);
      setSuggestStats(r.stats);
    } catch (e) {
      setError(t("suggestError", errText(e)));
    } finally {
      setSuggesting(null);
    }
  };

  const onFile = async (e: Event): Promise<void> => {
    const text = await readFile(e.currentTarget as HTMLInputElement);
    if (text === undefined) return;
    const r = parseAssignment(text);
    if (!r.ok) {
      setError(t(`importErr_${r.error}`) + (r.detail ? " " + t("importErrEntry", r.detail) : ""));
      return;
    }
    setError(null);
    setSelected(new Set());
    setAssignment(r.assignment);
    setSuggestStats(null);
  };

  const rows = useMemo((): MapRow[] => {
    if (!assignment) return [];
    return entries.map((e) => ({
      id: e.id,
      norm: e.norm,
      title: e.title,
      oldPath: e.path.join(" › "),
      target: targetOf(assignment, e.norm),
      confidence: assignment.items[e.norm]?.confidence ?? 0,
    }));
  }, [entries, assignment]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter(
      (r) =>
        r.confidence <= threshold &&
        (!q || r.title.toLowerCase().includes(q) || r.norm.includes(q) || r.oldPath.toLowerCase().includes(q) || r.target.toLowerCase().includes(q)),
    );
  }, [rows, threshold, query]);

  const targets = useMemo(() => (assignment ? [KEEP_IN_BAR, ...categoryPaths(assignment)] : []), [assignment]);
  const normOf = useMemo(() => new Map(rows.map((r) => [r.id, r.norm])), [rows]);

  const change = (norms: string[], target: string): void => {
    if (assignment && target) setAssignment(setTarget(assignment, norms, target));
  };

  return (
    <section class="wz-section wz-mapping">
      <div class="wz-row-inline">
        <p class="wz-grow">{t("importIntro")}</p>
        <label class="btn">
          {t("importButton")}
          <input type="file" accept=".json,application/json" hidden onChange={onFile} disabled={!!suggesting} />
        </label>
      </div>
      <div class="wz-row-inline">
        <p class="wz-grow muted">{t("suggestIntro")}</p>
        <button type="button" class="btn" onClick={onSuggest} disabled={!!suggesting}>
          {t("suggestButton")}
        </button>
      </div>
      {suggesting && (
        <div class="wz-progress">
          <progress max={suggesting[1] || 1} value={suggesting[0]} />
          <span class="muted">{t("suggestRunning", suggesting[0], suggesting[1])}</span>
        </div>
      )}
      {error && <p class="wz-error">{error}</p>}
      {suggestStats && <SuggestWarnings stats={suggestStats} />}
      {assignment && (
        <>
          <p class="muted">
            {t("importLoaded", Object.keys(assignment.items).length, assignment.categories.length)}
          </p>
          <div class="wz-split">
            <CategoryEditor assignment={assignment} setAssignment={setAssignment} />
            <div class="wz-table-wrap">
              <div class="wz-toolbar">
                <label class="wz-threshold">
                  {t("mappingThreshold", threshold.toFixed(2))}
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={threshold}
                    onInput={(e) => setThreshold(Number(e.currentTarget.value))}
                  />
                </label>
                <input
                  class="wz-input"
                  type="search"
                  placeholder={t("mappingFilter")}
                  value={query}
                  onInput={(e) => setQuery(e.currentTarget.value)}
                />
                <span class="muted">{t("mappingRows", shown.length, rows.length)}</span>
              </div>
              <div class="wz-toolbar">
                <label class="wz-check">
                  <input
                    type="checkbox"
                    checked={shown.length > 0 && shown.every((r) => selected.has(r.id))}
                    onChange={(e) =>
                      setSelected(e.currentTarget.checked ? new Set(shown.map((r) => r.id)) : new Set())
                    }
                  />
                  {t("mappingSelectAll")}
                </label>
                {selected.size > 0 && (
                  <>
                    <span class="muted">{t("countSelected", selected.size)}</span>
                    <TargetSelect targets={targets} value={bulk} onChange={setBulk} placeholder />
                    <button
                      type="button"
                      class="btn small"
                      disabled={!bulk}
                      onClick={() => {
                        change(
                          [...selected].map((id) => normOf.get(id)).filter((n): n is string => n !== undefined),
                          bulk,
                        );
                        setSelected(new Set());
                      }}
                    >
                      {t("mappingBulkApply")}
                    </button>
                  </>
                )}
              </div>
              <VirtualTable
                rows={shown}
                targets={targets}
                selected={selected}
                onToggle={(id) => {
                  const next = new Set(selected);
                  if (next.has(id)) next.delete(id);
                  else next.add(id);
                  setSelected(next);
                }}
                onChange={(norm, target) => change([norm], target)}
              />
            </div>
          </div>
        </>
      )}
    </section>
  );
}

function SuggestWarnings({ stats }: { stats: SuggestStats }) {
  const w = suggestWarnings(stats);
  if (!w.noModel && !w.mostlyInbox) return null;
  return (
    <div class="wz-warn">
      {w.noModel && <p class="wz-warn-model">{t("suggestNoModel")}</p>}
      {w.mostlyInbox && <p class="wz-warn-inbox">{t("suggestMostlyInbox", stats.toInbox, stats.total)}</p>}
    </div>
  );
}

function TargetSelect({
  targets,
  value,
  onChange,
  placeholder,
}: {
  targets: string[];
  value: string;
  onChange(v: string): void;
  placeholder?: boolean;
}) {
  const list = value && !targets.includes(value) ? [...targets, value] : targets;
  return (
    <select class="wz-select" value={value} onChange={(e) => onChange(e.currentTarget.value)}>
      {placeholder && <option value="">{t("colNewCategory")}</option>}
      {list.map((v) => (
        <option key={v} value={v}>
          {targetLabel(v)}
        </option>
      ))}
    </select>
  );
}

/** Only the visible rows are rendered, so ~1100 rows stay smooth. */
function VirtualTable({
  rows,
  targets,
  selected,
  onToggle,
  onChange,
}: {
  rows: MapRow[];
  targets: string[];
  selected: Set<string>;
  onToggle(id: string): void;
  onChange(norm: string, target: string): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(400);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const start = Math.max(0, Math.floor(scroll / ROW_H) - 10);
  const end = Math.min(rows.length, Math.ceil((scroll + height) / ROW_H) + 10);
  return (
    <div class="wz-table">
      <div class="wz-tr wz-th">
        <span />
        <span>{t("colTitle")}</span>
        <span>{t("colOldPath")}</span>
        <span>{t("colNewCategory")}</span>
        <span class="num">{t("colConfidence")}</span>
      </div>
      <div class="wz-scroll" ref={ref} onScroll={(e) => setScroll(e.currentTarget.scrollTop)}>
        <div style={{ height: `${rows.length * ROW_H}px`, position: "relative" }}>
          {rows.slice(start, end).map((r, i) => (
            <div
              key={r.id}
              class={`wz-tr${selected.has(r.id) ? " selected" : ""}`}
              style={{ top: `${(start + i) * ROW_H}px` }}
            >
              <input type="checkbox" checked={selected.has(r.id)} onChange={() => onToggle(r.id)} />
              <span class="wz-cell" title={r.norm}>
                {r.title}
              </span>
              <span class="wz-cell muted" title={r.oldPath}>
                {r.oldPath}
              </span>
              <TargetSelect targets={targets} value={r.target} onChange={(v) => onChange(r.norm, v)} />
              <span class="num muted">{r.confidence > 0 ? r.confidence.toFixed(2) : "–"}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function NameInput({ initial, onCommit }: { initial: string; onCommit(name: string): boolean }) {
  const [value, setValue] = useState(initial);
  useEffect(() => setValue(initial), [initial]);
  const commit = (): void => {
    if (value.trim() === initial) return;
    if (!onCommit(value)) setValue(initial);
  };
  return (
    <input
      class="wz-input"
      value={value}
      onInput={(e) => setValue(e.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        if (e.key === "Escape") {
          e.preventDefault();
          setValue(initial);
        }
      }}
    />
  );
}

function AddInput({ placeholder, onAdd }: { placeholder: string; onAdd(name: string): boolean }) {
  const [value, setValue] = useState("");
  const add = (): void => {
    if (value.trim() && onAdd(value)) setValue("");
  };
  return (
    <div class="wz-add">
      <input
        class="wz-input"
        placeholder={placeholder}
        value={value}
        onInput={(e) => setValue(e.currentTarget.value)}
        onKeyDown={(e) => e.key === "Enter" && add()}
      />
      <button type="button" class="btn small" onClick={add} disabled={!value.trim()}>
        {t("catAdd")}
      </button>
    </div>
  );
}

function CategoryEditor({
  assignment,
  setAssignment,
}: {
  assignment: Assignment;
  setAssignment(a: Assignment): void;
}) {
  const [invalid, setInvalid] = useState(false);
  /** applies an edit; false (and a hint) if it was rejected */
  const edit = (next: Assignment): boolean => {
    const ok = next !== assignment;
    setInvalid(!ok);
    if (ok) setAssignment(next);
    return ok;
  };
  const del = (path: string) => (
    <button type="button" class="btn small danger-outline" title={t("catDelete")} onClick={() => edit(deleteCategory(assignment, path))}>
      ×
    </button>
  );
  return (
    <div class="wz-cats">
      <div class="nav-heading">{t("categories")}</div>
      {invalid && <p class="wz-error small">{t("catInvalid")}</p>}
      <ul>
        {assignment.categories.map((c) =>
          c.name === INBOX_TITLE ? (
            <li key={c.name} class="wz-cat">
              <span class="wz-fixed">{t("viewInbox")}</span>
            </li>
          ) : (
            <li key={c.name} class="wz-cat">
              <div class="wz-cat-row">
                <NameInput initial={c.name} onCommit={(n) => edit(renameCategory(assignment, c.name, n))} />
                {del(c.name)}
              </div>
              <ul class="wz-children">
                {(c.children ?? []).map((ch) => (
                  <li key={ch.name} class="wz-cat-row">
                    <NameInput
                      initial={ch.name}
                      onCommit={(n) => edit(renameCategory(assignment, `${c.name}/${ch.name}`, n))}
                    />
                    {del(`${c.name}/${ch.name}`)}
                  </li>
                ))}
                <li>
                  <AddInput
                    placeholder={t("catNewChildPlaceholder")}
                    onAdd={(n) => edit(addCategory(assignment, n, c.name))}
                  />
                </li>
              </ul>
            </li>
          ),
        )}
      </ul>
      <AddInput
        placeholder={t("catNewPlaceholder")}
        onAdd={(n) => edit(addCategory(assignment, n))}
      />
    </div>
  );
}

// ---------- ③ duplicates

function DupesStep({
  dupes,
  unchecked,
  setUnchecked,
}: {
  dupes: ReturnType<typeof findDuplicates>;
  unchecked: Set<string>;
  setUnchecked(s: Set<string>): void;
}) {
  const count = dupes.reduce((n, g) => n + g.remove.filter((e) => !unchecked.has(e.id)).length, 0);
  const toggle = (id: string): void => {
    const next = new Set(unchecked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setUnchecked(next);
  };
  const line = (e: BookmarkEntry) => (
    <>
      <span class="wz-cell">{e.title}</span>
      <span class="wz-cell muted">{e.path.join(" › ")}</span>
      <span class="muted num">{formatDate(e.dateAdded)}</span>
    </>
  );
  return (
    <section class="wz-section">
      <p>{t("dupesIntro")}</p>
      {dupes.length === 0 ? (
        <p class="muted">{t("dupesNone")}</p>
      ) : (
        <>
          <p class="muted">{t("dupesCount", count)}</p>
          <div class="wz-dupes">
            {dupes.map((g) => (
              <div key={g.norm} class="wz-dupe">
                <div class="wz-dupe-url" title={g.norm}>
                  {g.norm}
                </div>
                <div class="wz-dupe-line">
                  <span class="wz-badge">{t("dupesKeep")}</span>
                  {line(g.keep)}
                </div>
                {g.remove.map((e) => (
                  <label key={e.id} class="wz-dupe-line">
                    <input type="checkbox" checked={!unchecked.has(e.id)} onChange={() => toggle(e.id)} />
                    {line(e)}
                  </label>
                ))}
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

// ---------- ④ summary and apply

function ApplyStep({
  assignment,
  confirmed,
  dupesUnreviewed,
  dupeEntries,
  session,
  running,
  setRunning,
  onRestore,
}: {
  assignment: Assignment;
  confirmed: Set<string>;
  dupesUnreviewed: boolean;
  dupeEntries: Map<string, BookmarkEntry>;
  session: string;
  running: boolean;
  setRunning(r: boolean): void;
  onRestore(): void;
}) {
  const [ops, setOps] = useState<RebuildOp[] | null>(null);
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const [result, setResult] = useState<RebuildResult | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  /** extra confirmation when most moves go to Eingang */
  const [inboxOk, setInboxOk] = useState(false);

  useEffect(() => {
    api.getTree().then(
      (tree) => setOps(buildRebuildPlan(tree, assignment, confirmed)),
      (e: unknown) => setMessage(t("applyError", errText(e))),
    );
  }, [assignment, confirmed]);

  const count = (kind: RebuildOp["kind"]): number => ops?.filter((o) => o.kind === kind).length ?? 0;
  const inbox = useMemo(() => inboxMoveStats(ops ?? []), [ops]);
  const blocked = inbox.needsConfirm && !inboxOk;

  const apply = async (): Promise<void> => {
    setRunning(true);
    setMessage(null);
    setResult(null);
    const warn = (e: BeforeUnloadEvent): void => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    let device: string | undefined;
    try {
      device = await getDeviceId();
      if (!(await acquireLock(api, device, Date.now(), session, await getDeviceLabel()))) {
        const lock = (await readSettings(api)).lock;
        device = undefined; // not ours: never release it
        setMessage(
          t("applyLocked", lock?.label ?? lock?.device ?? "?", lock ? new Date(lock.since).toLocaleString() : "?"),
        );
        return;
      }
      // Plan against the tree as it is now; remember original dates before duplicates go away.
      const tree = await api.getTree();
      const entries = rebuildEntries(tree);
      await rememberOriginalAdded(entries);
      const nameMap = new Map<string, string>();
      const walk = (n: chrome.bookmarks.BookmarkTreeNode): void => {
        nameMap.set(n.id, n.title || n.url || n.id);
        for (const c of n.children ?? []) walk(c);
      };
      for (const n of tree) walk(n);
      setNames(nameMap);
      const plan = buildRebuildPlan(tree, assignment, confirmed);
      setOps(plan);
      // moves are recorded as own operations, so the auto-sort never re-sorts what the rebuild placed
      const res = await applyRebuildPlan(plan, withOwnOps(api), (done, total) => setProgress([done, total]));
      await updateSettings(api, (s) => ({ ...s, categories: assignment.categories, keepInBar: assignment.keepInBar ?? [] }));
      setResult(res);
    } catch (e) {
      console.error("Bookmark5: rebuild failed", e);
      setMessage(t("applyError", errText(e)));
    } finally {
      if (device !== undefined) {
        await releaseLock(api, device, session).catch((e: unknown) => console.error("Bookmark5: releasing lock failed", e));
      }
      window.removeEventListener("beforeunload", warn);
      setRunning(false);
    }
  };

  const opLabel = (op: RebuildOp): string => {
    switch (op.kind) {
      case "createFolder":
        return t("opCreateFolder", op.title);
      case "move":
        return t("opMove", names.get(op.id) ?? op.id);
      case "remove":
        return t("opRemove", names.get(op.id) ?? op.id);
      case "removeFolder":
        return t("opRemoveFolder", names.get(op.id) ?? op.id);
    }
  };

  return (
    <section class="wz-section">
      <p>{t("summaryIntro")}</p>
      {!ops ? (
        <p class="muted">{t("summaryLoading")}</p>
      ) : (
        <ul class="wz-summary">
          <li>{t("summaryFolders", count("createFolder"))}</li>
          <li>{t("summaryMoves", count("move"))}</li>
          <li class="wz-summary-inbox">{t("summaryInbox", inbox.inbox)}</li>
          <li>{t("summaryRemovals", count("remove"))}</li>
          <li>{t("summaryFolderRemovals", count("removeFolder"))}</li>
        </ul>
      )}
      {dupesUnreviewed && <p class="muted">{t("dupesNotReviewed")}</p>}
      {ops && count("remove") > 0 && (
        <ul class="wz-skipped wz-remove-list">
          {ops.map((op) => {
            if (op.kind !== "remove") return null;
            const e = dupeEntries.get(op.id);
            return (
              <li key={op.id}>
                <span class="wz-cell">{e?.title ?? op.id}</span>
                <span class="muted wz-cell">{e?.path.join(" › ") ?? ""}</span>
              </li>
            );
          })}
        </ul>
      )}
      {!result && inbox.needsConfirm && (
        <label class="wz-check wz-warn wz-inbox-confirm">
          <input type="checkbox" checked={inboxOk} disabled={running} onChange={(e) => setInboxOk(e.currentTarget.checked)} />
          {t("applyConfirmInbox", inbox.inbox, inbox.moves)}
        </label>
      )}
      {!result && (
        <button type="button" class="btn primary" disabled={!ops || running || blocked} onClick={apply}>
          {t("applyButton")}
        </button>
      )}
      {progress && (running || result) && (
        <div class="wz-progress">
          <progress max={progress[1] || 1} value={progress[0]} />
          <span class="muted">{t("applyRunning", progress[0], progress[1])}</span>
        </div>
      )}
      {message && (
        <div class="wz-error">
          <p>{message}</p>
          <button type="button" class="btn small" onClick={onRestore} disabled={running}>
            {t("gotoRestore")}
          </button>
        </div>
      )}
      {result && (
        <>
          <p class="wz-ok">{t("applyDone", result.applied, result.skipped.length)}</p>
          {result.skipped.length > 0 && (
            <>
              <div class="nav-heading">{t("applySkipped")}</div>
              <ul class="wz-skipped">
                {result.skipped.map((s, i) => (
                  <li key={i}>
                    <span class="wz-cell">{opLabel(s.op)}</span>
                    <span class="muted">{skipReason(s.reason)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </section>
  );
}

// ---------- ⑤ restore

function RestoreStep({ disabled }: { disabled: boolean }) {
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [state, setState] = useState<{ busy?: boolean; created?: number; error?: string }>({});
  const onFile = async (e: Event): Promise<void> => {
    const input = e.currentTarget as HTMLInputElement;
    const name = input.files?.[0]?.name ?? "";
    const text = await readFile(input);
    if (text !== undefined) {
      setFile({ name, text });
      setState({});
    }
  };
  const restore = async (): Promise<void> => {
    if (!file) return;
    setState({ busy: true });
    try {
      const { created } = await restoreIntoFolder(file.text, api);
      setState({ created });
    } catch (e) {
      setState({ error: errText(e) });
    }
  };
  return (
    <section class="wz-section">
      <p>{t("restoreIntro")}</p>
      <p class="muted">{t("restoreAlt")}</p>
      <div class="wz-row-inline">
        <label class="btn">
          {t("restoreChoose")}
          <input type="file" accept=".json,application/json" hidden onChange={onFile} />
        </label>
        {file && <span class="muted wz-cell">{file.name}</span>}
        <button type="button" class="btn primary" disabled={!file || state.busy || disabled} onClick={restore}>
          {state.busy ? t("restoreBusy") : t("restoreButton")}
        </button>
      </div>
      {state.created !== undefined && <p class="wz-ok">{t("restoreDone", state.created)}</p>}
      {state.error && <p class="wz-error">{t("restoreError", state.error)}</p>}
    </section>
  );
}
