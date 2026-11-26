import type { BookmarksApi } from "./bookmarks-api";
import { findRoots, rootFolders } from "./tree";

type Node = chrome.bookmarks.BookmarkTreeNode;

const escapeHtml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const seconds = (ms: number | undefined): number => Math.floor((ms ?? 0) / 1000);

/** Local date as YYYY-MM-DD. */
function localDate(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Netscape bookmark file in the format Brave exports. */
export function toNetscapeHtml(roots: Node[]): string {
  const ids = findRoots(roots);
  const lines: string[] = [];

  const folder = (n: Node, depth: number, toolbar: boolean): void => {
    const pad = "    ".repeat(depth);
    const added = seconds(n.dateAdded);
    const modified = seconds(n.dateGroupModified ?? n.dateAdded);
    const toolbarAttr = toolbar ? ' PERSONAL_TOOLBAR_FOLDER="true"' : "";
    lines.push(`${pad}<DT><H3 ADD_DATE="${added}" LAST_MODIFIED="${modified}"${toolbarAttr}>${escapeHtml(n.title)}</H3>`);
    lines.push(`${pad}<DL><p>`);
    children(n, depth + 1);
    lines.push(`${pad}</DL><p>`);
  };
  const children = (n: Node, depth: number): void => {
    for (const c of n.children ?? []) {
      if (c.url !== undefined) {
        const pad = "    ".repeat(depth);
        lines.push(`${pad}<DT><A HREF="${escapeHtml(c.url)}" ADD_DATE="${seconds(c.dateAdded)}">${escapeHtml(c.title)}</A>`);
      } else {
        folder(c, depth, false);
      }
    }
  };

  for (const top of rootFolders(roots)) {
    if (top.id === ids.other) children(top, 1);
    else folder(top, 1, top.id === ids.bar);
  }

  return [
    "<!DOCTYPE NETSCAPE-Bookmark-file-1>",
    "<!-- This is an automatically generated file.",
    "     It will be read and overwritten.",
    "     DO NOT EDIT! -->",
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    "<TITLE>Bookmarks</TITLE>",
    "<H1>Bookmarks</H1>",
    "<DL><p>",
    ...lines,
    "</DL><p>",
    "",
  ].join("\n");
}

export function toBackupJson(roots: Node[]): string {
  return JSON.stringify({ version: 1, createdAt: new Date().toISOString(), tree: roots });
}

/** The part of chrome.storage.local used for local backups. */
export interface BackupStorage {
  get(keys: null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string[]): Promise<void>;
}

const BACKUP_PREFIX = "backup:";
const KEEP_LOCAL_BACKUPS = 3;

/**
 * Stores the JSON backup in chrome.storage.local under `backup:<ISO timestamp>` and keeps only the
 * newest 3. Resolves with the key; rejects if storing fails.
 */
export async function storeLocalBackup(
  roots: Node[],
  storage: BackupStorage = chrome.storage.local as unknown as BackupStorage,
  now = new Date(),
): Promise<string> {
  const key = BACKUP_PREFIX + now.toISOString();
  await storage.set({ [key]: toBackupJson(roots) });
  // The new backup always stays (even with a clock set back); of the others the newest 2 stay.
  const others = Object.keys(await storage.get(null))
    .filter((k) => k.startsWith(BACKUP_PREFIX) && k !== key)
    .sort()
    .reverse();
  const old = others.slice(KEEP_LOCAL_BACKUPS - 1);
  if (old.length > 0) await storage.remove(old);
  return key;
}

export interface DownloadsApi {
  download(o: { url: string; filename: string; saveAs: boolean }): Promise<number>;
  onChanged: {
    addListener(cb: (delta: { id: number; state?: { current?: string } }) => void): void;
    removeListener(cb: (delta: { id: number; state?: { current?: string } }) => void): void;
  };
}

const chromeDownloads = (): DownloadsApi => ({
  download: (o) => chrome.downloads.download(o),
  onChanged: chrome.downloads.onChanged as unknown as DownloadsApi["onChanged"],
});

/** Starts one download and resolves when it reaches `complete`; rejects on `interrupted`. */
function downloadAndWait(api: DownloadsApi, url: string, filename: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    // Events can arrive before download() resolves with the id, so remember all states seen.
    const seen = new Map<number, string>();
    let myId: number | undefined;
    const settle = (): void => {
      const state = myId === undefined ? undefined : seen.get(myId);
      if (state === "complete") {
        api.onChanged.removeListener(listener);
        resolve();
      } else if (state === "interrupted") {
        api.onChanged.removeListener(listener);
        reject(new Error(`Download of ${filename} was interrupted`));
      }
    };
    const listener = (delta: { id: number; state?: { current?: string } }): void => {
      if (delta.state?.current) seen.set(delta.id, delta.state.current);
      settle();
    };
    api.onChanged.addListener(listener);
    api.download({ url, filename, saveAs: false }).then(
      (id) => {
        myId = id;
        settle();
      },
      (err) => {
        api.onChanged.removeListener(listener);
        reject(err);
      },
    );
  });
}

/** Downloads the HTML and JSON backup; resolves only when both downloads are complete. */
export async function downloadBackup(roots: Node[], downloads: DownloadsApi = chromeDownloads()): Promise<void> {
  const date = localDate();
  const files: [string, string, string][] = [
    [toNetscapeHtml(roots), `bookmark5-backup-${date}.html`, "text/html;charset=utf-8"],
    [toBackupJson(roots), `bookmark5-backup-${date}.json`, "application/json"],
  ];
  const urls = files.map(([content, , type]) => URL.createObjectURL(new Blob([content], { type })));
  try {
    await Promise.all(files.map(([, name], i) => downloadAndWait(downloads, urls[i]!, name)));
  } finally {
    for (const u of urls) URL.revokeObjectURL(u);
  }
}

/**
 * Recreates a JSON backup inside a new "Bookmark5-Wiederherstellung YYYY-MM-DD" folder under
 * Other Bookmarks. Only creates nodes; never removes, moves or updates anything.
 * `created` counts every created node, including the wrapper folder and the root subfolders.
 */
export async function restoreIntoFolder(backupJson: string, api: BookmarksApi): Promise<{ created: number }> {
  let parsed: { version?: unknown; tree?: unknown };
  try {
    parsed = JSON.parse(backupJson);
  } catch {
    throw new Error("Backup is not valid JSON");
  }
  if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.tree)) {
    throw new Error("Unsupported backup format");
  }
  const roots = rootFolders(parsed.tree as Node[]);
  const otherId = findRoots(await api.getTree()).other;

  let created = 0;
  const copy = async (n: Node, parentId: string): Promise<void> => {
    if (n.url !== undefined) {
      await api.create({ parentId, title: n.title, url: n.url });
      created++;
      return;
    }
    const folder = await api.create({ parentId, title: n.title });
    created++;
    for (const c of n.children ?? []) await copy(c, folder.id);
  };

  const wrapper = await api.create({ parentId: otherId, title: `Bookmark5-Wiederherstellung ${localDate()}` });
  created++;
  for (const r of roots) await copy(r, wrapper.id);
  return { created };
}
