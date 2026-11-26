/** Hostname of a normalized URL ("www." is already stripped by normalizeUrl); "" for non-web URLs. */
export function hostOf(norm: string): string {
  try {
    const u = new URL(norm);
    return u.protocol === "https:" || u.protocol === "http:" ? u.hostname : "";
  } catch {
    return "";
  }
}

/** Minimum bookmarks of one host before a domain rule is derived. */
export const RULE_MIN_COUNT = 3;
/** Minimum share of those bookmarks that must sit in one category. */
export const RULE_MIN_SHARE = 0.9;

/** host → category when ≥ 3 bookmarks of that host exist and ≥ 90 % share one category. */
export function deriveDomainRules(labeled: { norm: string; category: string }[]): Map<string /* host */, string> {
  const byHost = new Map<string, Map<string, number>>();
  for (const l of labeled) {
    const host = hostOf(l.norm);
    if (!host) continue;
    const counts = byHost.get(host) ?? new Map<string, number>();
    counts.set(l.category, (counts.get(l.category) ?? 0) + 1);
    byHost.set(host, counts);
  }
  const rules = new Map<string, string>();
  for (const [host, counts] of byHost) {
    let total = 0;
    let best = "";
    let bestCount = 0;
    for (const [cat, n] of counts) {
      total += n;
      if (n > bestCount) [best, bestCount] = [cat, n];
    }
    if (total >= RULE_MIN_COUNT && bestCount / total >= RULE_MIN_SHARE) rules.set(host, best);
  }
  return rules;
}
