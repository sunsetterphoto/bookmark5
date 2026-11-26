export interface BookmarkEntry {
  id: string;
  parentId: string;
  url: string;
  norm: string;
  title: string;
  dateAdded: number;
  path: string[];
  rootKind: "bar" | "other" | "mobile";
}

/** Title of the bar's direct child folder that serves as the inbox for unsorted bookmarks. */
export const INBOX_TITLE = "Eingang";

export interface Assignment {
  version: 1;
  categories: { name: string; description: string; children?: { name: string }[] }[];
  items: Record<string /* norm */, { path: string /* "KI" | "Projekte/Website" */; confidence: number /* 0..1 */ }>;
  keepInBar?: string[]; // norms of direct links that stay in the bar root
}

/** Shared settings, stored in the synced "Bookmark5-Einstellungen" bookmark. */
export interface Settings {
  version: 1;
  categories: Assignment["categories"];
  /** norms of direct links that stay in the bar root */
  keepInBar: string[];
  autoThreshold: number;
  /** norms of favorite bookmarks (normalized URLs) */
  favorites?: string[];
  /** ms timestamp of the last write; picks the newest when Sync left several settings bookmarks */
  updatedAt?: number;
  /** set while one device runs the rebuild; expires after 30 min */
  lock?: {
    device: string;
    since: number;
    /** random per wizard session (two tabs of one profile) */
    session?: string;
    /** device label from the settings dialog, shown instead of the raw id */
    label?: string;
  };
}
