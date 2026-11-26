/** Max length of an embedding input text built from a bookmark. */
const MAX_TEXT = 200;

/** e5 passage for a bookmark: `"passage: " + title + " | " + host + " " + pathWords`, capped at 200 chars. */
export function bookmarkText(e: { title: string; url: string }): string {
  let host = "";
  let pathWords = "";
  try {
    const u = new URL(e.url);
    host = u.hostname;
    pathWords = u.pathname
      .split(/[/\-_.]/)
      .filter((w) => w.length >= 3)
      .join(" ");
  } catch {
    // unparsable url: title only
  }
  return ("passage: " + e.title + " | " + host + " " + pathWords).slice(0, MAX_TEXT);
}

/** e5 query for a category: `"query: " + name + ". " + description`. */
export function categoryText(c: { name: string; description: string }): string {
  return "query: " + c.name + ". " + c.description;
}
