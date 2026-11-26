import { bookmarkText } from "./classify/text";
import type { KeyValueStorage } from "./clicks";
import { openDb } from "./db";
import type { BookmarkEntry } from "./types";

/** Message sent to the offscreen document. */
export interface EmbedRequest {
  type: "b5-embed";
  texts: string[];
}
export type EmbedResponse = { ok: true; vectors: number[][] } | { ok: false; error: string };

export const EMBED_BATCH = 32;
export const MODEL_STATUS_KEY = "modelStatus";
export type ModelStatus = "ready" | "error";

let creating: Promise<void> | null = null;

async function hasOffscreenDocument(): Promise<boolean> {
  if (chrome.runtime.getContexts) {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    });
    return contexts.length > 0;
  }
  return (await chrome.offscreen.hasDocument?.()) ?? false;
}

/** Creates the single offscreen document if needed; concurrent callers share one creation. */
function ensureOffscreen(): Promise<void> {
  creating ??= (async () => {
    if (await hasOffscreenDocument()) return;
    try {
      await chrome.offscreen.createDocument({
        url: "offscreen.html",
        reasons: [chrome.offscreen.Reason.WORKERS],
        justification: "local embedding model",
      });
    } catch (err) {
      // another context created it in the meantime
      if (!String(err).includes("single offscreen")) throw err;
    }
  })().finally(() => {
    creating = null;
  });
  return creating;
}

/** Mean-pooled, normalized 384-dim e5 vectors, computed in the offscreen document in batches of 32. */
export async function embed(texts: string[]): Promise<Float32Array[]> {
  await ensureOffscreen();
  const out: Float32Array[] = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH) {
    const request: EmbedRequest = { type: "b5-embed", texts: texts.slice(i, i + EMBED_BATCH) };
    const res = (await chrome.runtime.sendMessage(request)) as EmbedResponse | undefined;
    if (!res) throw new Error("offscreen document did not answer");
    if (!res.ok) throw new Error(res.error);
    for (const v of res.vectors) out.push(Float32Array.from(v));
  }
  return out;
}

/** 32-bit FNV-1a hash as 8 hex chars. */
export function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export interface VectorDeps {
  embed: (texts: string[]) => Promise<Float32Array[]>;
  storage: KeyValueStorage;
}

/**
 * Embeddings currently being computed, keyed by norm + textHash. Concurrent getVectors calls wait for
 * the owner's result instead of embedding the same text again; resolves undefined if embedding failed.
 */
const inflight = new Map<string, Promise<Float32Array | undefined>>();

/**
 * Vector per bookmark norm. Uses the `vectors` store and embeds only texts that are new or whose
 * textHash changed; a text that another call is already embedding is awaited, not embedded twice.
 * If embedding fails (model missing, WASM blocked) it resolves with the cached vectors that exist and
 * sets `modelStatus = "error"`.
 */
export async function getVectors(
  entries: BookmarkEntry[],
  deps: VectorDeps = { embed, storage: chrome.storage.local },
): Promise<Map<string, Float32Array>> {
  const result = new Map<string, Float32Array>();
  const todo: { norm: string; text: string; textHash: string; key: string; done: (v?: Float32Array) => void }[] = [];
  const waits: { norm: string; p: Promise<Float32Array | undefined> }[] = [];
  const seen = new Set<string>();
  const db = await openDb();
  try {
    try {
      for (const e of entries) {
        if (seen.has(e.norm)) continue;
        seen.add(e.norm);
        const text = bookmarkText(e);
        const textHash = fnv1a(text);
        const rec = await db.get("vectors", e.norm);
        if (rec && rec.textHash === textHash) {
          result.set(e.norm, rec.vec);
          continue;
        }
        // check and register synchronously after the read, so exactly one caller owns each text
        const key = e.norm + " " + textHash;
        const pending = inflight.get(key);
        if (pending) {
          waits.push({ norm: e.norm, p: pending });
          continue;
        }
        let done!: (v?: Float32Array) => void;
        inflight.set(key, new Promise((r) => (done = r)));
        todo.push({ norm: e.norm, text, textHash, key, done });
      }
      if (todo.length > 0) await embedTodo(todo, db, result, deps);
    } finally {
      // release every text this call owns (unembedded ones resolve undefined)
      for (const t of todo) {
        t.done(result.get(t.norm));
        inflight.delete(t.key);
      }
    }
    for (const w of waits) {
      const vec = await w.p;
      if (vec) result.set(w.norm, vec);
    }
    return result;
  } finally {
    db.close();
  }
}

async function embedTodo(
  todo: { norm: string; text: string; textHash: string }[],
  db: Awaited<ReturnType<typeof openDb>>,
  result: Map<string, Float32Array>,
  deps: VectorDeps,
): Promise<void> {
  try {
    for (let i = 0; i < todo.length; i += EMBED_BATCH) {
      const batch = todo.slice(i, i + EMBED_BATCH);
      const vecs = await deps.embed(batch.map((t) => t.text));
      if (vecs.length !== batch.length) throw new Error("embed returned a wrong number of vectors");
      const tx = db.transaction("vectors", "readwrite");
      batch.forEach((t, j) => {
        const vec = vecs[j]!;
        void tx.store.put({ norm: t.norm, textHash: t.textHash, vec });
        result.set(t.norm, vec);
      });
      await tx.done;
    }
  } catch (err) {
    console.warn("Bookmark5: embedding failed", err);
    await deps.storage.set({ [MODEL_STATUS_KEY]: "error" satisfies ModelStatus });
    // result keeps cached vectors plus batches that succeeded (and were stored) before the failure
    return;
  }
  await deps.storage.set({ [MODEL_STATUS_KEY]: "ready" satisfies ModelStatus });
}
