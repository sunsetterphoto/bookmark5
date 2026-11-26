import type { BookmarksApi } from "./bookmarks-api";
import type { KeyValueStorage } from "./clicks";
import { withLock } from "./locks";
import { findRoots } from "./tree";
import type { Assignment, Settings } from "./types";

export type { Settings } from "./types";

type Node = chrome.bookmarks.BookmarkTreeNode;

/** Folder under "Other bookmarks" that holds the settings bookmark (never shown in the toolbar). */
export const SETTINGS_FOLDER = ".bookmark5";
export const SETTINGS_TITLE = "Bookmark5-Einstellungen";
export const LOCK_TTL_MS = 30 * 60 * 1000;
const PREFIX = "data:application/json;base64,";
const DEVICE_KEY = "deviceId";

/**
 * autoThreshold 0.5 = lowest confidence with >= 92 % correct auto-moves (90 % target plus margin, as weights
 * and threshold are chosen on the same data) in `npm run eval` (scripts/eval.ts, 5-fold CV on the seed
 * data, 2026-11-25): precision 92.9 % at 39.3 % coverage with vectors; 96.6 % at 14.0 % coverage in the
 * fallback without the model (rules + naive Bayes).
 */
export const DEFAULT_SETTINGS: Settings = { version: 1, categories: [], keepInBar: [], autoThreshold: 0.5 };

const defaults = (): Settings => structuredClone(DEFAULT_SETTINGS);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(s: string): string {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/** Own bookmark in the `.bookmark5` folder holding the favorites (see favorites.ts). */
export const FAVORITES_TITLE = "Bookmark5-Favoriten";

export function encodeFavorites(favorites: readonly string[], updatedAt: number): string {
  return PREFIX + toBase64Url(JSON.stringify({ version: 1, favorites, updatedAt }));
}

/** The favorites of a favorites data: URL; undefined for anything malformed or another version. Never throws. */
export function decodeFavorites(url: string): string[] | undefined {
  if (!url.startsWith(PREFIX)) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(fromBase64Url(url.slice(PREFIX.length)));
  } catch {
    return undefined;
  }
  if (!isObj(raw) || raw.version !== 1 || !Array.isArray(raw.favorites)) return undefined;
  return [...new Set(raw.favorites.filter((x): x is string => typeof x === "string"))];
}

/** Favorites bookmarks in the `.bookmark5` folders whose value decodes (undecodable ones are never used). */
export function validFavoritesBookmarks(folders: Node[]): { node: Node; favorites: string[] }[] {
  const out: { node: Node; favorites: string[] }[] = [];
  for (const f of folders) {
    for (const n of f.children ?? []) {
      if (n.url === undefined || n.title !== FAVORITES_TITLE) continue;
      const favorites = decodeFavorites(n.url);
      if (favorites) out.push({ node: n, favorites });
    }
  }
  return out;
}

export function encodeSettings(s: Settings): string {
  return PREFIX + toBase64Url(JSON.stringify(s));
}


/** Folder title usable as a category: non-empty and without "/" (the path separator). */
const isName = (v: unknown): v is string => typeof v === "string" && !!v.trim() && !v.includes("/");

/** Validates categories; returns undefined if any entry is malformed. */
export function parseCategories(v: unknown): Assignment["categories"] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: Assignment["categories"] = [];
  for (const c of v) {
    if (!isObj(c) || !isName(c.name)) return undefined;
    const cat: Assignment["categories"][number] = {
      name: c.name,
      description: typeof c.description === "string" ? c.description : "",
    };
    if (c.children !== undefined) {
      if (!Array.isArray(c.children)) return undefined;
      const children: { name: string }[] = [];
      for (const ch of c.children) {
        if (!isObj(ch) || !isName(ch.name)) return undefined;
        children.push({ name: ch.name });
      }
      cat.children = children;
    }
    out.push(cat);
  }
  return out;
}

/** Parses a settings data: URL; undefined for anything malformed. Never throws. */
export function decodeSettings(url: string): Settings | undefined {
  if (!url.startsWith(PREFIX)) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(fromBase64Url(url.slice(PREFIX.length)));
  } catch {
    return undefined;
  }
  if (!isObj(raw) || raw.version !== 1) return undefined;
  const categories = parseCategories(raw.categories ?? []);
  if (!categories) return undefined;
  const s: Settings = {
    version: 1,
    categories,
    keepInBar: Array.isArray(raw.keepInBar) ? raw.keepInBar.filter((x): x is string => typeof x === "string") : [],
    autoThreshold:
      typeof raw.autoThreshold === "number" && raw.autoThreshold >= 0 && raw.autoThreshold <= 1
        ? raw.autoThreshold
        : DEFAULT_SETTINGS.autoThreshold,
  };
  if (Array.isArray(raw.favorites)) {
    s.favorites = [...new Set(raw.favorites.filter((x): x is string => typeof x === "string"))];
  }
  if (typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt)) s.updatedAt = raw.updatedAt;
  const lock = raw.lock;
  if (isObj(lock) && typeof lock.device === "string" && typeof lock.since === "number") {
    s.lock = { device: lock.device, since: lock.since };
    if (typeof lock.session === "string") s.lock.session = lock.session;
    if (typeof lock.label === "string" && lock.label) s.lock.label = lock.label;
  }
  return s;
}

/** One settings bookmark found under "Other bookmarks" (Sync can leave several, one per device). */
export interface Candidate {
  folder: Node;
  bm: Node;
  settings: Settings | undefined;
}

const rank = (c: Candidate): number => (!c.settings ? 0 : c.settings.categories.length > 0 ? 2 : 1);

/**
 * Deterministic choice between settings candidates: valid with categories, then valid, then corrupt;
 * within a rank the newest write (`updatedAt`), then the newest bookmark, then the lowest id.
 */
function better(a: Candidate, b: Candidate): Candidate {
  if (rank(a) !== rank(b)) return rank(a) > rank(b) ? a : b;
  const ua = a.settings?.updatedAt ?? 0;
  const ub = b.settings?.updatedAt ?? 0;
  if (ua !== ub) return ua > ub ? a : b;
  const da = a.bm.dateAdded ?? 0;
  const db = b.bm.dateAdded ?? 0;
  if (da !== db) return da > db ? a : b;
  return a.bm.id.localeCompare(b.bm.id, undefined, { numeric: true }) <= 0 ? a : b;
}

/**
 * All `.bookmark5` folders directly under "Other bookmarks" and the settings bookmarks inside them (only
 * bookmarks titled SETTINGS_TITLE count; the favorites bookmark in the same folder is never a candidate).
 */
export async function scanSettings(
  api: BookmarksApi,
): Promise<{ otherId: string; folders: Node[]; chosen: Candidate | undefined }> {
  const tree = await api.getTree();
  const otherId = findRoots(tree).other;
  const find = (nodes: Node[]): Node | undefined => {
    for (const n of nodes) {
      if (n.id === otherId) return n;
      const hit = n.children ? find(n.children) : undefined;
      if (hit) return hit;
    }
    return undefined;
  };
  const folders = (find(tree)?.children ?? []).filter((n) => n.url === undefined && n.title === SETTINGS_FOLDER);
  let chosen: Candidate | undefined;
  for (const folder of folders) {
    for (const bm of folder.children ?? []) {
      if (bm.url === undefined || bm.title !== SETTINGS_TITLE) continue;
      const c: Candidate = { folder, bm, settings: decodeSettings(bm.url) };
      chosen = chosen ? better(chosen, c) : c;
    }
  }
  return { otherId, folders, chosen };
}

/** The settings bookmark in use (see `better`), or undefined if none exists. Other copies are never deleted. */
export async function findSettingsBookmark(api: BookmarksApi): Promise<Node | undefined> {
  return (await scanSettings(api)).chosen?.bm;
}

/**
 * Current settings; defaults if the bookmark is missing or corrupt. Rethrows when the bookmarks API
 * fails, so a transient error never leads to defaults being written over the shared settings.
 */
export async function readSettingsStrict(api: BookmarksApi): Promise<Settings> {
  return (await scanSettings(api)).chosen?.settings ?? defaults();
}

/** Like readSettingsStrict, but also defaults when the API fails (for display only). Never throws. */
export async function readSettings(api: BookmarksApi): Promise<Settings> {
  try {
    return await readSettingsStrict(api);
  } catch {
    return defaults();
  }
}

/**
 * Writes the settings into the chosen settings bookmark, stamped with `updatedAt` = now; creates the folder
 * and bookmark if missing.
 */
export async function writeSettings(api: BookmarksApi, s: Settings, now: number = Date.now()): Promise<void> {
  const url = encodeSettings({ ...s, updatedAt: now });
  const { otherId, folders, chosen } = await scanSettings(api);
  if (chosen) {
    await api.update(chosen.bm.id, { url });
    return;
  }
  const folder = folders[0] ?? (await api.create({ parentId: otherId, title: SETTINGS_FOLDER }));
  await api.create({ parentId: folder.id, title: SETTINGS_TITLE, url });
}

/** Lock name for every read-modify-write of the settings bookmark. */
export const SETTINGS_LOCK = "b5-settings";

/**
 * Read-modify-write of the settings under the "b5-settings" lock: strict read (rejects on an API error
 * without writing), `change` returns the new settings or null to write nothing. Resolves to what was written.
 * Once a (decodable) favorites bookmark exists, the legacy `favorites` field is dropped from the write, so the
 * one-time migration can never bring old favorites back.
 */
export function updateSettings(
  api: BookmarksApi,
  change: (s: Settings) => Settings | null,
  now: number = Date.now(),
): Promise<Settings | null> {
  return withLock(SETTINGS_LOCK, async () => {
    const { folders, chosen } = await scanSettings(api);
    let next = change(chosen?.settings ?? defaults());
    if (!next) return null;
    if (next.favorites !== undefined && validFavoritesBookmarks(folders).length > 0) {
      const { favorites: _legacy, ...rest } = next;
      next = rest;
    }
    await writeSettings(api, next, now);
    return next;
  });
}

export function isLocked(s: Settings, now: number): boolean {
  return !!s.lock && now - s.lock.since < LOCK_TTL_MS;
}

/**
 * Takes the rebuild lock. False if a lock that has not expired is held by another device, or by the
 * same device in another session (a second tab). Throws if the bookmarks API fails.
 */
export async function acquireLock(
  api: BookmarksApi,
  device: string,
  now: number,
  session?: string,
  label?: string,
): Promise<boolean> {
  const written = await updateSettings(api, (s) => {
    if (isLocked(s, now) && (s.lock?.device !== device || s.lock.session !== session)) return null;
    const lock: NonNullable<Settings["lock"]> = { device, since: now };
    if (session !== undefined) lock.session = session;
    if (label) lock.label = label;
    return { ...s, lock };
  });
  return written !== null;
}

/**
 * Removes the lock. With `device` (and `session`), a lock held by another device (or session) is left alone.
 * Throws if the bookmarks API fails.
 */
export async function releaseLock(api: BookmarksApi, device?: string, session?: string): Promise<void> {
  await updateSettings(api, (s) => {
    if (!s.lock || (device !== undefined && s.lock.device !== device)) return null;
    if (session !== undefined && s.lock.session !== session) return null;
    const { lock: _lock, ...rest } = s;
    return rest;
  });
}

export const DEVICE_LABEL_KEY = "deviceLabel";

/** Device label chosen in the settings dialog ("" if none). Never throws. */
export async function getDeviceLabel(storage: KeyValueStorage = chrome.storage.local): Promise<string> {
  try {
    const v = (await storage.get(DEVICE_LABEL_KEY))[DEVICE_LABEL_KEY];
    return typeof v === "string" ? v.trim() : "";
  } catch {
    return "";
  }
}

/** Random id of this browser profile, created once and kept in chrome.storage.local. */
export async function getDeviceId(storage: KeyValueStorage = chrome.storage.local): Promise<string> {
  const cur = (await storage.get(DEVICE_KEY))[DEVICE_KEY];
  if (typeof cur === "string" && cur) return cur;
  const id = crypto.randomUUID();
  await storage.set({ [DEVICE_KEY]: id });
  return id;
}
