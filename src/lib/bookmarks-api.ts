type Node = chrome.bookmarks.BookmarkTreeNode;

export interface BookmarksApi {
  getTree(): Promise<Node[]>;
  getChildren(id: string): Promise<Node[]>;
  create(d: { parentId?: string; index?: number; title?: string; url?: string }): Promise<Node>;
  move(id: string, d: { parentId?: string; index?: number }): Promise<Node>;
  update(id: string, c: { title?: string; url?: string }): Promise<Node>;
  remove(id: string): Promise<void>;
}

/** Adapter over the real chrome.bookmarks promise API. */
export const chromeBookmarksApi: BookmarksApi = {
  getTree: () => chrome.bookmarks.getTree(),
  getChildren: (id) => chrome.bookmarks.getChildren(id),
  create: (d) => chrome.bookmarks.create(d),
  move: (id, d) => chrome.bookmarks.move(id, d),
  update: (id, c) => chrome.bookmarks.update(id, c),
  remove: (id) => chrome.bookmarks.remove(id),
};
