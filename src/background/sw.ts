import {
  considerForAutosort,
  createRuntimeClassifier,
  dropStaleSuggestions,
  findNode,
  inboxFolderIds,
  type ConsiderDeps,
  type Roots,
} from "../lib/autosort";
import { chromeBookmarksApi } from "../lib/bookmarks-api";
import { recordVisit, seedClicks } from "../lib/clicks";
import { rememberOriginalAdded } from "../lib/db";
import { embed, getVectors } from "../lib/embed-client";
import { parseFavoriteOpsMessage, updateFavorites } from "../lib/favorites";
import { isOwnOp, recordOwnOps } from "../lib/own-ops";
import { readSettingsStrict } from "../lib/settings";
import { findRoots, flattenTree } from "../lib/tree";
import { normalizeUrl } from "../lib/url";

// Cache of normalized bookmark urls, refreshed whenever the bookmark tree changes.
let normsPromise: Promise<Set<string>> | null = null;

async function loadEntries() {
  return flattenTree(await chrome.bookmarks.getTree());
}

function bookmarkNorms(): Promise<Set<string>> {
  normsPromise ??= loadEntries().then(
    (entries) => new Set(entries.map((e) => e.norm)),
    (e: unknown) => {
      normsPromise = null;
      throw e;
    },
  );
  return normsPromise;
}

function invalidateNorms(): void {
  normsPromise = null;
}

async function init(): Promise<void> {
  const entries = await loadEntries();
  await rememberOriginalAdded(entries);
  await seedClicks(entries, chrome.history);
}

/** Preview rules are per New Tab page; drop stale ones left by closed tabs or a crash. */
function clearPreviewRules(): void {
  chrome.declarativeNetRequest
    .getSessionRules()
    .then((rules) => chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: rules.map((r) => r.id) }))
    .catch((e: unknown) => console.warn("Bookmark5: clearing preview rules failed", e));
}

// MV3: all listeners are registered synchronously at top level.
const runInit = (): void => {
  init().catch((e: unknown) => console.warn("Bookmark5: init failed", e));
};
chrome.runtime.onInstalled.addListener(() => {
  clearPreviewRules();
  runInit();
});
chrome.runtime.onStartup.addListener(() => {
  clearPreviewRules();
  runInit();
});

// ---------- auto-sorting (spec 6.6, 6.8)

const api = chromeBookmarksApi;
const settings = () => readSettingsStrict(api);
// Context cached in the SW; invalidated on every bookmark change (the settings live in a bookmark, too).
const classifier = createRuntimeClassifier({ api, settings, getVectors: (entries) => getVectors(entries), embed });
let rootsPromise: Promise<Roots> | null = null;
const autosortDeps: ConsiderDeps = {
  random: Math.random,
  now: Date.now,
  api,
  classify: (id) => classifier.classify(id),
  settings,
  storage: chrome.storage.local,
  recordOwnOp: (id) => recordOwnOps([id]),
  isOwnOp: (id) => isOwnOp(id),
  // root folder ids never change while the browser runs
  roots: () =>
    (rootsPromise ??= api.getTree().then(findRoots, (e: unknown) => {
      rootsPromise = null;
      throw e;
    })),
};
/** Folder ids of Eingang (and inside it) and of all folders; refreshed after any folder change. */
let foldersPromise: Promise<{ inbox: Set<string>; all: Set<string> }> | null = null;
function folders(): Promise<{ inbox: Set<string>; all: Set<string> }> {
  foldersPromise ??= api.getTree().then(
    (tree) => {
      const all = new Set<string>();
      const walk = (n: chrome.bookmarks.BookmarkTreeNode): void => {
        if (n.url !== undefined) return;
        all.add(n.id);
        n.children?.forEach(walk);
      };
      tree.forEach(walk);
      return { inbox: inboxFolderIds(tree), all };
    },
    (e: unknown) => {
      foldersPromise = null;
      throw e;
    },
  );
  return foldersPromise;
}
const invalidateFolders = (): void => {
  foldersPromise = null;
};

/** ids waiting for their auto-sort */
const pending = new Set<string>();

function onTreeChanged(): void {
  invalidateNorms();
  classifier.invalidate();
}

function dropSuggestions(norms: string[]): void {
  dropStaleSuggestions(norms, api, chrome.storage.local).catch((e: unknown) =>
    console.warn("Bookmark5: dropping suggestions failed", e),
  );
}

const urlsOf = (n: chrome.bookmarks.BookmarkTreeNode): string[] =>
  n.url !== undefined ? [n.url] : (n.children ?? []).flatMap(urlsOf);

// Only new bookmarks are auto-sorted (spec 6.6); a move is a deliberate action and is never re-sorted.
chrome.bookmarks.onCreated.addListener((id, node) => {
  onTreeChanged();
  if (node.url === undefined) invalidateFolders();
  considerForAutosort(id, autosortDeps, pending, node).catch((e: unknown) =>
    console.warn("Bookmark5: auto-sort failed", id, e),
  );
});
chrome.bookmarks.onMoved.addListener((id, info) => {
  onTreeChanged();
  // suggestions are only kept while the bookmark sits in Eingang: clean up only after a move out of it
  folders()
    .then(async (f) => {
      if (f.all.has(id)) invalidateFolders();
      if (!f.inbox.has(info.oldParentId)) return;
      const tree = await api.getTree();
      const node = findNode(tree, id);
      if (!node) return;
      await dropStaleSuggestions(urlsOf(node).map(normalizeUrl), api, chrome.storage.local, tree);
    })
    .catch((e: unknown) => console.warn("Bookmark5: dropping suggestions failed", e));
});
chrome.bookmarks.onRemoved.addListener((_id, info) => {
  onTreeChanged();
  if (info.node.url === undefined) invalidateFolders();
  dropSuggestions(urlsOf(info.node).map(normalizeUrl));
});
chrome.bookmarks.onChanged.addListener(() => {
  onTreeChanged();
  invalidateFolders(); // a folder may have been renamed to or from Eingang
});

chrome.history.onVisited.addListener((item) => {
  if (!item.url) return;
  void bookmarkNorms().then((norms) => recordVisit(item.url!, norms, chrome.history));
});

// Star clicks a closing New Tab page could not write itself (pagehide). Same lock as the page's writes.
chrome.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  const ops = parseFavoriteOpsMessage(msg);
  if (!ops) return false;
  updateFavorites(api, ops).then(
    () => sendResponse({ ok: true }),
    (e: unknown) => {
      console.warn("Bookmark5: saving favorites from a closed tab failed", e);
      sendResponse({ ok: false });
    },
  );
  return true;
});
