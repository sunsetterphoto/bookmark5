// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  downloadBackup,
  restoreIntoFolder,
  storeLocalBackup,
  toBackupJson,
  toNetscapeHtml,
  type DownloadsApi,
} from "../src/lib/backup";
import { flattenTree } from "../src/lib/tree";
import { createFakeBookmarks } from "./fake-bookmarks";

type N = chrome.bookmarks.BookmarkTreeNode;
const f = (id: string, title: string, children: N[], folderType?: string, dateAdded = 1_700_000_000_000): N =>
  ({ id, title, children, dateAdded, ...(folderType ? { folderType } : {}) }) as N;
const b = (id: string, title: string, url: string, dateAdded: number): N => ({ id, title, url, dateAdded }) as N;

const tree = (): N[] => [
  f("0", "", [
    f(
      "1",
      "Lesezeichenleiste",
      [
        b("10", "Heise & Co <news>", "https://heise.de/?a=1&b=2", 1_600_000_123_456),
        f("11", 'KI "Tools"', [b("12", "Claude", "https://claude.ai/", 1_650_000_000_999), f("13", "Leer", [])]),
      ],
      "bookmarks-bar",
    ),
    f("2", "Weitere Lesezeichen", [b("20", "Other", "https://o.example/", 1_500_000_000_000)], "other"),
    f("3", "Mobile Lesezeichen", [b("30", "Mob", "https://m.example/", 1_400_000_000_000)], "mobile"),
  ]),
];

// wrapper + 3 root folders + 2 sub folders (KI, Leer) + 4 links
const NODE_COUNT = 1 + 3 + 2 + 4;

describe("toNetscapeHtml", () => {
  const html = toNetscapeHtml(tree());

  it("starts with the Netscape header", () => {
    expect(html.startsWith("<!DOCTYPE NETSCAPE-Bookmark-file-1>\n")).toBe(true);
    expect(html).toContain('<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">');
    expect(html).toContain("<TITLE>Bookmarks</TITLE>");
    expect(html).toContain("<H1>Bookmarks</H1>");
  });

  it("marks the bar with PERSONAL_TOOLBAR_FOLDER and uses seconds for ADD_DATE", () => {
    expect(html).toMatch(
      /<H3 ADD_DATE="1700000000" LAST_MODIFIED="1700000000" PERSONAL_TOOLBAR_FOLDER="true">Lesezeichenleiste<\/H3>/,
    );
    expect(html).toContain('ADD_DATE="1600000123"');
    expect(html).not.toContain("ICON");
  });

  it("escapes &, <, > and quotes in titles and hrefs", () => {
    expect(html).toContain("Heise &amp; Co &lt;news&gt;</A>");
    expect(html).toContain('HREF="https://heise.de/?a=1&amp;b=2"');
    expect(html).toContain("KI &quot;Tools&quot;</H3>");
  });

  it("puts other-bookmarks children at the top level and mobile as own folder", () => {
    expect(html).toContain('\n    <DT><A HREF="https://o.example/" ADD_DATE="1500000000">Other</A>');
    expect(html).not.toContain("Weitere Lesezeichen</H3>");
    expect(html).toContain("Mobile Lesezeichen</H3>");
  });

  it("round-trips through a DOM parser: same links, titles, ADD_DATEs", () => {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const links = [...doc.querySelectorAll("a")].map((a) => ({
      title: a.textContent,
      url: a.getAttribute("href"),
      added: Number(a.getAttribute("add_date")),
    }));
    const expected = flattenTree(tree()).map((x) => ({ title: x.title, url: x.url, added: Math.floor(x.dateAdded / 1000) }));
    expect(links).toHaveLength(4);
    for (const exp of expected) {
      const got = links.find((l) => l.url === exp.url)!;
      expect(got.title).toBe(exp.title);
      expect(got.added).toBe(exp.added);
    }
    expect([...doc.querySelectorAll("h3")].map((h) => h.textContent)).toEqual([
      "Lesezeichenleiste",
      'KI "Tools"',
      "Leer",
      "Mobile Lesezeichen",
    ]);
  });
});

describe("toBackupJson", () => {
  it("wraps the tree with version and createdAt", () => {
    const o = JSON.parse(toBackupJson(tree()));
    expect(o.version).toBe(1);
    expect(Number.isNaN(Date.parse(o.createdAt))).toBe(false);
    expect(o.tree).toEqual(tree());
  });
});

describe("storeLocalBackup", () => {
  const memory = () => {
    const data: Record<string, unknown> = { deviceId: "keep-me" };
    return {
      data,
      get: async (_keys: null) => ({ ...data }),
      set: async (items: Record<string, unknown>) => void Object.assign(data, items),
      remove: async (keys: string[]) => keys.forEach((k) => delete data[k]),
    };
  };

  it("stores the JSON backup under backup:<ISO timestamp>", async () => {
    const st = memory();
    const key = await storeLocalBackup(tree(), st, new Date("2026-11-25T10:00:00.000Z"));
    expect(key).toBe("backup:2026-11-25T10:00:00.000Z");
    expect(JSON.parse(st.data[key] as string).tree).toEqual(tree());
  });

  it("keeps only the newest 3 backups and leaves other keys alone", async () => {
    const st = memory();
    for (const day of ["21", "22", "23", "24", "25"]) {
      await storeLocalBackup(tree(), st, new Date(`2026-11-${day}T10:00:00.000Z`));
    }
    expect(Object.keys(st.data).sort()).toEqual([
      "backup:2026-11-23T10:00:00.000Z",
      "backup:2026-11-24T10:00:00.000Z",
      "backup:2026-11-25T10:00:00.000Z",
      "deviceId",
    ]);
  });

  it("rejects when storing fails", async () => {
    const st = { ...memory(), set: async () => Promise.reject(new Error("quota")) };
    await expect(storeLocalBackup(tree(), st)).rejects.toThrow("quota");
  });
});

function fakeDownloads() {
  const listeners = new Set<(d: { id: number; state?: { current?: string } }) => void>();
  const started: { url: string; filename: string; saveAs: boolean }[] = [];
  const api: DownloadsApi = {
    download: async (o) => {
      started.push(o);
      return started.length;
    },
    onChanged: { addListener: (l) => listeners.add(l), removeListener: (l) => listeners.delete(l) },
  };
  const emit = (id: number, current: string) => listeners.forEach((l) => l({ id, state: { current } }));
  return { api, started, emit, listeners };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("downloadBackup", () => {
  it("resolves only after both downloads completed, with the right file names", async () => {
    const d = fakeDownloads();
    let done = false;
    const p = downloadBackup(tree(), d.api).then(() => {
      done = true;
    });
    await tick();
    expect(d.started.map((s) => s.filename)).toEqual([
      expect.stringMatching(/^bookmark5-backup-\d{4}-\d{2}-\d{2}\.html$/),
      expect.stringMatching(/^bookmark5-backup-\d{4}-\d{2}-\d{2}\.json$/),
    ]);
    expect(d.started.every((s) => s.saveAs === false && s.url.startsWith("blob:"))).toBe(true);
    d.emit(1, "complete");
    await tick();
    expect(done).toBe(false);
    d.emit(2, "complete");
    await p;
    expect(done).toBe(true);
    expect(d.listeners.size).toBe(0);
  });

  it("rejects when a download is interrupted", async () => {
    const d = fakeDownloads();
    const p = downloadBackup(tree(), d.api);
    await tick();
    d.emit(1, "complete");
    d.emit(2, "interrupted");
    await expect(p).rejects.toThrow(/interrupted/);
    expect(d.listeners.size).toBe(0);
  });
});

describe("restoreIntoFolder", () => {
  it("creates the dated folder under other and recreates all nodes without removing anything", async () => {
    const api = createFakeBookmarks();
    const res = await restoreIntoFolder(toBackupJson(tree()), api);
    const t = await api.getTree();
    const other = t[0]!.children!.find((n) => n.id === "2")!;
    const d = new Date();
    const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    expect(other.children).toHaveLength(1);
    const wrap = other.children![0]!;
    expect(wrap.title).toBe(`Bookmark5-Wiederherstellung ${stamp}`);
    expect(wrap.children!.map((c) => c.title)).toEqual(["Lesezeichenleiste", "Weitere Lesezeichen", "Mobile Lesezeichen"]);
    const bar = wrap.children![0]!;
    expect(bar.children!.map((c) => c.title)).toEqual(["Heise & Co <news>", 'KI "Tools"']);
    expect(bar.children![1]!.children!.map((c) => c.title)).toEqual(["Claude", "Leer"]);
    expect(bar.children![0]!.url).toBe("https://heise.de/?a=1&b=2");
    expect(res.created).toBe(NODE_COUNT);
    expect(api.calls.filter((c) => ["remove", "move", "update"].includes(c.method))).toEqual([]);
  });

  it("accepts a backup whose tree is the bare root folders", async () => {
    const api = createFakeBookmarks();
    const roots = tree()[0]!.children!;
    const res = await restoreIntoFolder(JSON.stringify({ version: 1, createdAt: "x", tree: roots }), api);
    expect(res.created).toBe(NODE_COUNT);
  });

  it("rejects an invalid backup before creating anything", async () => {
    const api = createFakeBookmarks();
    await expect(restoreIntoFolder('{"version":2,"tree":[]}', api)).rejects.toThrow();
    await expect(restoreIntoFolder("not json", api)).rejects.toThrow();
    expect(api.calls.filter((c) => c.method === "create")).toEqual([]);
  });
});
