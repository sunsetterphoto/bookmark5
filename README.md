# Bookmark5

Bookmark5 is a Chromium (Manifest V3) extension, built for Brave, that replaces the new tab page with a file-manager style
bookmark browser and keeps your bookmarks sorted. It works with your real browser bookmarks and runs entirely locally.

## What it does

- **Three-pane new tab:** categories on the left, bookmark list in the middle, live preview with details and actions on the right.
- **"All" table:** every bookmark in a table with sortable columns (title, domain, category, date added, click count, last opened).
  Select several rows to change their category in one go.
- **Preview:** click a bookmark to see the page in a preview frame. If a page cannot be shown, a fallback card appears.
- **Click counts:** every visit to a bookmarked URL is counted, plus "most used" and "recently added" views.
- **Rebuild assistant:** turns an untidy bookmark tree into a clean category structure. It makes a backup first, shows the
  proposed changes for review, then applies them. A backup can be restored.
- **Local learning auto-sort:** newly created bookmarks are sorted into the matching category when the classifier is confident.
  Otherwise they go to the **Eingang / Inbox** folder with the three best suggestions as one-click buttons. Every manual
  move you make is learned immediately.
- **Layouts:** every view can be shown as **Details** (sortable table), **List**, **Icons** (tile grid with large
  favicons) or **Cards** (wider tiles with domain, date added and clicks). The switcher sits at the top of the middle pane.
  The choice is remembered per view (each folder and each special view) and per device. Defaults: "All" → Details,
  "Favorites" → Icons, everything else → List.
- **Favorites:** a star on every bookmark in every layout and in the preview. The **Favorites** view at the top of the
  sidebar lists them with a count. In Details, Icons and Cards you can star or unstar the whole selection from the toolbar.
  Press **F** to star or unstar the focused bookmark. Duplicates of the same URL share one star.
- **Start view:** in Settings, choose what a new tab shows first: Favorites, Frequent, Recent, All or the last used view
  (default). This setting is per device.
- **Settings:** device label, start view, category descriptions and the auto-move threshold. Which links stay directly on
  the bookmarks bar is chosen in step 2 of the rebuild assistant (target "Bookmarks bar").

## Keyboard

- `/` focuses the search field, `Esc` clears it.
- `↑`/`↓` move the selection. In Icons and Cards, `←`/`→` move by one tile and `↑`/`↓` by one row; at the last row
  `↓` stays where it is.
- `Enter` opens the bookmark, `Ctrl+Enter` opens it in a background tab.
- `F` stars or unstars the focused bookmark.
- Details, Icons and Cards select like a file manager: `Ctrl`+click toggles, `Shift`+click selects a range.

## Screenshots

All screenshots use a demo profile with made-up bookmarks.

| Favorites as icons | List with live preview |
|---|---|
| ![Favorites view in the Icons layout](docs/screenshots/favorites-icons.png) | ![List layout with the preview pane](docs/screenshots/list-preview.png) |

| "All" as a sortable table | Cards, dark theme |
|---|---|
| ![All bookmarks in the Details layout](docs/screenshots/all-details.png) | ![Cards layout in dark mode](docs/screenshots/cards-dark.png) |

## Install

**Ready-made build:** download `Bookmark5-vX.Y.Z.zip` from the Releases page, unzip it into a permanent folder and
load that folder as described below (the model is included, nothing else to download).

**From source:** requires Node.js 20 or newer and a Chromium-based browser (developed for Brave).

```
npm install
npm run fetch-model   # downloads the embedding model (~120 MB) from Hugging Face and copies the ONNX runtime
npm run build
```

Then open `brave://extensions` (or `chrome://extensions`), enable **Developer mode**, click **Load unpacked** and select
the `dist/` folder. Open a new tab.

## Using the rebuild assistant

1. **Back up first.** The assistant saves the complete bookmark tree (in extension storage and as downloadable files,
   including an HTML export). Without a successful backup nothing is changed.
2. **Choose how to assign categories:** import an assignment file (JSON mapping URLs to categories) or let Bookmark5
   **suggest automatically**.
3. **Review.** Check and adjust the proposed assignments, rename or add categories. Duplicates are only removed when you
   have reviewed and confirmed them in this step.
4. **Apply.** Category folders are created on the bookmarks bar and bookmarks are moved (not recreated), so IDs, added
   dates and browser sync are kept. Bookmarks in "Other bookmarks" and "Mobile bookmarks" are moved too; bookmarks
   without a category go to **Eingang**, and old folders that end up empty are deleted. The summary shows how many
   bookmarks go to Eingang; if that is more than 80 % of all moves, you confirm it once more before applying.

"Suggest automatically" warns you when the model is missing (run `npm run fetch-model` first; otherwise the suggestions
come from rules only) and when more than half of the bookmarks would end up in Eingang.

**Restore:** the main path is the HTML backup, imported through the browser's own bookmark import (this keeps added dates).
The extension can also write the saved tree back into a new folder; added dates cannot be set by the extension API, so they
are lost there, but Bookmark5 keeps the originals in its own database. A restore never deletes anything.

## Multiple devices

- The **bookmark tree is the single source of truth.** Categories are folders, learned examples are the bookmarks inside
  them, and a correction is simply a move, which your browser sync carries to your other devices.
- Install the extension on **every desktop**. All installs normally reach the same decision because they share the same
  data and model.
- Only **newly created** bookmarks are auto-sorted, after a random delay of 5 to 25 seconds, and only when they were created
  in the root of the bookmarks bar, "Other bookmarks" or "Mobile bookmarks" (unless their link is kept on the bar). The
  bookmark is checked again before it is moved, so if another device already moved it, nothing happens.
- Bookmarks you put into a category folder yourself, and bookmarks you move, are never moved. To keep a new link on the
  bar, simply drag it back: moves are never re-sorted.
- Run the rebuild assistant on **one** device and let Sync settle before you open the new tab on the others.
- Renaming or adding category folders directly in Brave is not picked up as a category until you run the assistant again.
- Shared **settings** are stored as a bookmark inside a folder named `.bookmark5` under "Other bookmarks", so they sync
  with the tree. If Sync ever leaves two such folders, Bookmark5 uses the one with categories and the newest write; the
  other copy is left alone.
- **Favorites** are the same on every device. They are stored as normalized URLs in a second bookmark,
  `Bookmark5-Favoriten`, in the same `.bookmark5` folder, so a star never touches the shared settings. If Sync leaves
  several copies, Bookmark5 merges them (union) and writes the result back into every readable copy; copies it cannot
  read are left alone.
- **Layouts, start view and click counts are per device** and are not synced.

## Privacy

- Nothing leaves the browser. Titles, URLs and history are processed locally.
- The embedding model is bundled with the extension. There is no remote model, no CDN and no telemetry.
- The preview frame is loaded **credentialless** (without your cookies). To allow framing, response headers
  (`X-Frame-Options`, `Content-Security-Policy`) are stripped only for the previewed host and only for frames started by the
  extension page. Normal browsing is not affected.
- The only network traffic is the preview of the page you click on.

## Limitations

- Previews are often logged out, and some sites refuse to be shown or block scripts. Those fall back to a card.
- The first auto-sort run embeds all bookmarks once: about 1 to 2 minutes end to end, of which embedding takes about
  35 s for ~1000 bookmarks.
- The extension is about 150 MB with the model.
- Click counts start from the browser history, which covers roughly 90 days.
- Installed as an unpacked extension only. No store release.
- Favorites are merged as a union across devices. If you unstar a bookmark on one device while another device stars
  something else at the same moment, the unstarred bookmark can come back.
- Stars of bookmarks you delete stay in the stored list. They are never shown, and starring the same URL again
  simply reuses the entry.

## Evaluation

5-fold cross-validation on a private, hand-labelled set of about 1040 bookmarks in 14 categories:

| Mode | Result |
|---|---|
| Model mode, top-1 accuracy | 64.5 % |
| Model mode, top-3 accuracy | 81.9 % |
| Default auto-move threshold 0.5 | 92.9 % of auto-moves correct, 39.3 % of bookmarks auto-moved (coverage) |
| Without the model (rules and word statistics) | 96.6 % precision at 14.0 % coverage |

Everything uncertain goes to the Inbox with suggestions instead of being moved.

To reproduce on your own data, run `npm run fetch-model` once, then `npm run eval`. It needs two files you provide (the
`data/` folder is git-ignored):

- `data/seed-raw.json`: an array of `{ "url": "https://...", "title": "...", "path": "Category/Subfolder" }`.
  The first path segment is the label.
- `data/categories.json`: an array of `{ "name": "Category", "description": "short description" }`.

The script prints aggregate numbers only.

## Development

```
npm test        # unit tests (Vitest)
npm run dev     # watch build into dist/
npm run build   # production build
npx tsc --noEmit
```

Stack: Vite, TypeScript, Preact, Vitest, transformers.js (ONNX, WASM), IndexedDB.

## License

[MIT](LICENSE)

---

## Deutsch

Bookmark5 ist eine Chromium-Erweiterung (Manifest V3, gebaut für Brave). Sie ersetzt den neuen Tab durch eine
dateimanagerartige Lesezeichen-Ansicht und hält deine Lesezeichen sortiert. Alles läuft lokal.

**Funktionen**
- Drei Spalten: Kategorien, Liste, Vorschau mit Details.
- Ansicht **Alle** als Tabelle mit sortierbaren Spalten (Titel, Domain, Kategorie, hinzugefügt, Klicks, zuletzt geöffnet).
- Klickzähler pro Lesezeichen, Ansichten "Häufig" und "Zuletzt hinzugefügt".
- **Umbau-Assistent** mit Sicherung vorab, Prüfung der Vorschläge und Wiederherstellung.
- **Lernende Auto-Sortierung:** neue Lesezeichen werden bei hoher Sicherheit einsortiert, sonst landen sie im **Eingang** mit
  drei Vorschlägen. Jede manuelle Korrektur wird sofort gelernt.
- **Darstellungen:** jede Ansicht als **Details** (sortierbare Tabelle), **Liste**, **Symbole** (Kacheln mit großem
  Favicon) oder **Karten** (breite Kacheln mit Domain, Datum und Klicks). Die Wahl gilt pro Ansicht und pro Gerät.
  Standard: "Alle" → Details, "Favoriten" → Symbole, sonst Liste.
- **Favoriten:** ein Stern in jeder Darstellung und in der Vorschau, die Ansicht **Favoriten** ganz oben links mit Anzahl.
  In Details, Symbole und Karten lässt sich die Auswahl über die Werkzeugleiste markieren oder die Markierung aufheben.
  Taste **F** schaltet den Stern des fokussierten Lesezeichens um. Dubletten derselben URL teilen sich den Stern.
- **Startansicht** in den Einstellungen, pro Gerät: Favoriten, Häufig, Zuletzt, Alle oder zuletzt benutzte Ansicht (Standard).
- **Tastatur:** `/` Suche, `Esc` leert sie, `↑`/`↓` bewegen die Auswahl (in Symbole/Karten `←`/`→` um eine Kachel, `↑`/`↓`
  um eine Zeile; in der letzten Zeile bleibt `↓` stehen), `Enter` öffnet, `Strg+Enter` im Hintergrund-Tab, `F` Stern.
- Einstellungen: Gerätename, Startansicht, Kategorie-Beschreibungen und Schwelle. Welche Links direkt in der
  Lesezeichenleiste bleiben, legst du in Schritt 2 des Assistenten fest (Ziel "Lesezeichenleiste").

**Installation**

Fertiger Build: `Bookmark5-vX.Y.Z.zip` von der Releases-Seite laden, in einen festen Ordner entpacken und wie unten
beschrieben laden (das Modell ist enthalten). Aus dem Quellcode:
```
npm install
npm run fetch-model   # lädt das Modell (~120 MB) von Hugging Face und kopiert die ONNX-Runtime
npm run build
```
Dann `brave://extensions` öffnen, Entwicklermodus einschalten, "Entpackte Erweiterung laden" und den Ordner `dist/` wählen.

**Umbau-Assistent:** erst Sicherung, dann Zuordnungsdatei importieren oder automatisch vorschlagen lassen, in Schritt 3
prüfen (Dubletten werden nur nach dieser Prüfung entfernt), dann anwenden. Beim Anwenden werden auch die Lesezeichen aus
"Weitere Lesezeichen" und "Mobile Lesezeichen" verschoben, Lesezeichen ohne Kategorie kommen in den **Eingang**, und alte
Ordner, die dabei leer werden, werden gelöscht. Gehen mehr als 80 % der Verschiebungen in den Eingang, fragt der Assistent
noch einmal nach. Fehlt das Modell, warnt der Vorschlag (vorher `npm run fetch-model` ausführen). Wiederherstellen geht am
besten über den HTML-Import von Brave selbst.

**Mehrere Geräte:** Der Lesezeichenbaum ist die einzige Wahrheit. Auf jedem Desktop installieren; alle Geräte kommen im
Normalfall zur selben Entscheidung. Nur neu angelegte Lesezeichen in der Lesezeichenleiste, in "Weitere Lesezeichen" oder
"Mobile Lesezeichen" (jeweils oberste Ebene) werden nach 5 bis 25 s Zufallsverzögerung (mit erneuter Prüfung) automatisch
einsortiert, außer ihr Link ist im Assistenten für die Leiste festgelegt. Lesezeichen, die du selbst in einen Kategorie-Ordner
legst oder verschiebst, werden nie verschoben. Soll ein neuer Link in der Leiste bleiben, zieh ihn einfach zurück:
Verschiebungen werden nie neu sortiert. Den Assistenten auf **einem** Gerät ausführen und Sync abwarten, bevor du die
anderen öffnest. Kategorie-Ordner, die du direkt in Brave umbenennst oder anlegst, werden erst nach einem neuen
Assistenten-Lauf als Kategorie erkannt. Einstellungen liegen in einem Lesezeichen im Ordner `.bookmark5` unter "Weitere
Lesezeichen". Favoriten sind auf allen Geräten gleich: Sie liegen als normalisierte URLs in einem zweiten Lesezeichen
`Bookmark5-Favoriten` im selben Ordner `.bookmark5`, ein Stern ändert also nie die Einstellungen. Mehrere Kopien nach
einem Sync werden zusammengeführt (Vereinigung) und in jede lesbare Kopie zurückgeschrieben; unlesbare bleiben unangetastet.
Darstellungen, Startansicht und Klickzähler gelten pro Gerät.

**Datenschutz:** Nichts verlässt den Browser. Das Modell ist eingebaut, kein CDN, keine Telemetrie. Der Vorschau-Frame läuft
ohne Cookies (credentialless); das Entfernen der Frame-Header gilt nur für den betrachteten Host und nur für Frames der
Erweiterungsseite.

**Grenzen:** Vorschauen sind oft ausgeloggt oder werden von Seiten verweigert. Der erste Auto-Sortier-Lauf dauert insgesamt etwa
1 bis 2 Minuten (davon Einbettung etwa 35 s für ~1000 Lesezeichen). Die Erweiterung ist mit Modell etwa 150 MB groß. Klickzähler beginnen mit dem Verlauf der letzten
~90 Tage. Favoriten werden geräteübergreifend vereinigt: Entfernst du auf einem Gerät einen Stern, während ein anderes
gleichzeitig einen setzt, kann der entfernte zurückkommen. Sterne gelöschter Lesezeichen bleiben in der gespeicherten
Liste, werden aber nie angezeigt.

**Messwerte** (5-fach-Kreuzvalidierung, ~1040 Lesezeichen, 14 Kategorien): Top-1 64,5 %, Top-3 81,9 %. Bei Schwelle 0,5
sind 92,9 % der automatischen Verschiebungen richtig (39,3 % Abdeckung). Ohne Modell: 96,6 % Präzision bei 14,0 % Abdeckung.
`npm run eval` braucht zuerst `npm run fetch-model` und eigene Dateien `data/seed-raw.json` und `data/categories.json` (Format siehe oben).

**Entwicklung:** `npm test`, `npm run dev`. **Lizenz:** [MIT](LICENSE).
