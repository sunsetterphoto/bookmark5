import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { BookmarkEntry } from "./types";

export interface ClickRecord {
  norm: string;
  count: number;
  lastVisit: number;
  /** last 200 visit ids already counted */
  visitIds: string[];
  /** visits older than this were already counted and trimmed from visitIds */
  floor?: number;
}
export interface MetaRecord {
  norm: string;
  originalAdded: number;
}
export interface VectorRecord {
  norm: string;
  textHash: string;
  vec: Float32Array;
}

interface Schema extends DBSchema {
  clicks: { key: string; value: ClickRecord };
  meta: { key: string; value: MetaRecord };
  vectors: { key: string; value: VectorRecord };
}

export type Db = IDBPDatabase<Schema>;

export const DB_NAME = "bookmark5";

export function openDb(): Promise<Db> {
  return openDB<Schema>(DB_NAME, 1, {
    upgrade(db) {
      db.createObjectStore("clicks", { keyPath: "norm" });
      db.createObjectStore("meta", { keyPath: "norm" });
      db.createObjectStore("vectors", { keyPath: "norm" });
    },
  });
}

export async function getClicks(): Promise<Map<string, { count: number; lastVisit: number }>> {
  const db = await openDb();
  try {
    const all = await db.getAll("clicks");
    return new Map(all.map((r) => [r.norm, { count: r.count, lastVisit: r.lastVisit }]));
  } finally {
    db.close();
  }
}

export async function getMeta(norm: string): Promise<MetaRecord | undefined> {
  const db = await openDb();
  try {
    return await db.get("meta", norm);
  } finally {
    db.close();
  }
}

/** Stores the minimum dateAdded per norm; never overwrites with a later value. */
export async function rememberOriginalAdded(entries: BookmarkEntry[]): Promise<void> {
  const min = new Map<string, number>();
  for (const e of entries) {
    const cur = min.get(e.norm);
    if (cur === undefined || e.dateAdded < cur) min.set(e.norm, e.dateAdded);
  }
  const db = await openDb();
  try {
    const tx = db.transaction("meta", "readwrite");
    for (const [norm, originalAdded] of min) {
      const existing = await tx.store.get(norm);
      if (!existing || originalAdded < existing.originalAdded) {
        await tx.store.put({ norm, originalAdded });
      }
    }
    await tx.done;
  } finally {
    db.close();
  }
}

/** originalAdded per norm for all known bookmarks. */
export async function getAllMeta(): Promise<Map<string, number>> {
  const db = await openDb();
  try {
    const all = await db.getAll("meta");
    return new Map(all.map((r) => [r.norm, r.originalAdded]));
  } finally {
    db.close();
  }
}
