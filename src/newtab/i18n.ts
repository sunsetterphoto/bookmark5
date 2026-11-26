/** chrome.i18n.getMessage with a fallback to the key (tests, or a missing message). */
export function t(key: string, ...subs: (string | number)[]): string {
  const msg = typeof chrome !== "undefined" && chrome.i18n ? chrome.i18n.getMessage(key, subs.map(String)) : "";
  return msg || key;
}

let dateFormat: Intl.DateTimeFormat | undefined;

/** Short local date; "" for a missing timestamp. */
export function formatDate(ms: number): string {
  if (!ms) return "";
  dateFormat ??= new Intl.DateTimeFormat(undefined, { year: "numeric", month: "2-digit", day: "2-digit" });
  return dateFormat.format(ms);
}
