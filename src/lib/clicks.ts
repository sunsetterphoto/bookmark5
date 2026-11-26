import { openDb, type ClickRecord } from "./db";
import type { BookmarkEntry } from "./types";
import { normalizeUrl } from "./url";

export interface HistoryApi {
  getVisits(d: { url: string }): Promise<chrome.history.VisitItem[]>;
}

export interface KeyValueStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

const SEEDED_KEY = "clicksSeeded";
const MAX_VISIT_IDS = 200;

/** Applies not-yet-counted, non-reload visits to a record. Returns the number counted. */
function applyVisits(rec: ClickRecord, visits: chrome.history.VisitItem[]): number {
  const seen = new Set(rec.visitIds);
  const floor = rec.floor ?? 0;
  const sorted = [...visits].sort((x, y) => (x.visitTime ?? 0) - (y.visitTime ?? 0));
  let added = 0;
  for (const visit of sorted) {
    const time = visit.visitTime ?? 0;
    if (visit.transition === "reload" || seen.has(visit.visitId) || time < floor) continue;
    seen.add(visit.visitId);
    rec.visitIds.push(visit.visitId);
    rec.count++;
    rec.lastVisit = Math.max(rec.lastVisit, time);
    added++;
  }
  if (rec.visitIds.length > MAX_VISIT_IDS) {
    rec.visitIds = rec.visitIds.slice(-MAX_VISIT_IDS);
    // Everything older than the oldest retained id is remembered only by this floor.
    const times = new Map(sorted.map((v) => [v.visitId, v.visitTime ?? 0]));
    const oldestKept = Math.min(...rec.visitIds.map((id) => times.get(id) ?? Infinity));
    if (Number.isFinite(oldestKept)) rec.floor = Math.max(floor, oldestKept);
  }
  return added;
}

const emptyRecord = (norm: string): ClickRecord => ({ norm, count: 0, lastVisit: 0, visitIds: [] });

export async function seedClicks(
  entries: BookmarkEntry[],
  h: HistoryApi,
  storage: KeyValueStorage = chrome.storage.local,
): Promise<void> {
  if ((await storage.get(SEEDED_KEY))[SEEDED_KEY]) return;
  // One history lookup per distinct bookmark url (normalized duplicates share a record).
  const byNorm = new Map<string, ClickRecord>();
  for (const e of entries) {
    const rec = byNorm.get(e.norm) ?? emptyRecord(e.norm);
    byNorm.set(e.norm, rec);
    if (!/^https?:/i.test(e.url)) continue; // history only knows http(s)
    try {
      applyVisits(rec, await h.getVisits({ url: e.url }));
    } catch {
      // one failing lookup must not abort seeding
    }
  }
  const db = await openDb();
  try {
    const tx = db.transaction("clicks", "readwrite");
    for (const rec of byNorm.values()) if (rec.count > 0) await tx.store.put(rec);
    await tx.done;
  } finally {
    db.close();
  }
  await storage.set({ [SEEDED_KEY]: true });
}

export async function recordVisit(
  url: string,
  bookmarkNorms: Set<string>,
  h: HistoryApi,
): Promise<boolean> {
  const norm = normalizeUrl(url);
  if (!bookmarkNorms.has(norm)) return false;
  const visits = await h.getVisits({ url });
  const db = await openDb();
  try {
    const tx = db.transaction("clicks", "readwrite");
    const rec = (await tx.store.get(norm)) ?? emptyRecord(norm);
    const added = applyVisits(rec, visits);
    if (added > 0) await tx.store.put(rec);
    await tx.done;
    return added > 0;
  } finally {
    db.close();
  }
}
