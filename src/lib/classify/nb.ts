/** Weight of the host and registrable-domain features. */
const HOST_WEIGHT = 3;
/** Additive (Lidstone) smoothing. */
const SMOOTHING = 0.1;

export interface NBModel {
  /** categories sorted by name */
  categories: string[];
  docCount: Map<string, number>;
  /** category → feature → weighted count */
  featCount: Map<string, Map<string, number>>;
  /** category → sum of weighted counts */
  featTotal: Map<string, number>;
  vocabSize: number;
  docs: number;
}

const SECOND_LEVEL = new Set(["co", "com", "org", "net", "ac", "gov", "edu"]);
const HOST_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

/** Last two labels of a host, three for "co.uk"-style second-level domains. */
export function registrableDomain(host: string): string {
  const parts = host.split(".");
  const second = parts[parts.length - 2];
  const n = parts.length > 2 && second !== undefined && SECOND_LEVEL.has(second) ? 3 : 2;
  return parts.slice(-n).join(".");
}

/**
 * Weighted features of a bookmark text (see bookmarkText): every host-like token (the host after " | ")
 * gives `h:host` and `d:registrableDomain` with weight 3; every word (≥ 2 letters/digits) `w:word` and
 * every char 4-gram of the lowercased text `c:gram` with weight 1. The e5 prefix is ignored.
 */
export function nbFeatures(text: string): Map<string, number> {
  const t = text.replace(/^(passage|query): /, "").toLowerCase();
  const f = new Map<string, number>();
  const add = (k: string, w: number) => f.set(k, (f.get(k) ?? 0) + w);
  for (const tok of t.split(/\s+/)) {
    if (HOST_RE.test(tok) && /[a-z]/.test(tok)) {
      add("h:" + tok, HOST_WEIGHT);
      add("d:" + registrableDomain(tok), HOST_WEIGHT);
    }
  }
  for (const w of t.split(/[^\p{L}\p{N}]+/u)) if (w.length >= 2) add("w:" + w, 1);
  const s = t.replace(/\s+/g, " ").trim();
  for (let i = 0; i + 4 <= s.length; i++) add("c:" + s.slice(i, i + 4), 1);
  return f;
}

/** Multinomial naive Bayes over nbFeatures. */
export function trainNB(labeled: { text: string; category: string }[]): NBModel {
  const docCount = new Map<string, number>();
  const featCount = new Map<string, Map<string, number>>();
  const featTotal = new Map<string, number>();
  const vocab = new Set<string>();
  for (const l of labeled) {
    docCount.set(l.category, (docCount.get(l.category) ?? 0) + 1);
    const counts = featCount.get(l.category) ?? new Map<string, number>();
    featCount.set(l.category, counts);
    let total = featTotal.get(l.category) ?? 0;
    for (const [k, w] of nbFeatures(l.text)) {
      counts.set(k, (counts.get(k) ?? 0) + w);
      total += w;
      vocab.add(k);
    }
    featTotal.set(l.category, total);
  }
  const categories = [...docCount.keys()].sort((a, b) => a.localeCompare(b, "de"));
  return { categories, docCount, featCount, featTotal, vocabSize: vocab.size, docs: labeled.length };
}

/** NB softmax temperature: "mean" = total feature weight (calibrated), "sqrt" = its square root, "raw" = 1. */
export type NBTemperature = "mean" | "sqrt" | "raw";

/** Softmaxed posterior per category (sums to 1); empty map for an untrained model. */
export function nbScores(m: NBModel, text: string, temperature: NBTemperature = "mean"): Map<string, number> {
  const out = new Map<string, number>();
  if (m.docs === 0) return out;
  const feats = nbFeatures(text);
  const logs: number[] = [];
  for (const c of m.categories) {
    const counts = m.featCount.get(c)!;
    const denom = Math.log(m.featTotal.get(c)! + SMOOTHING * (m.vocabSize + 1));
    let lp = Math.log(m.docCount.get(c)! / m.docs);
    for (const [k, w] of feats) lp += w * (Math.log((counts.get(k) ?? 0) + SMOOTHING) - denom);
    logs.push(lp);
  }
  // Default: softmax over the per-feature mean log-likelihood (temperature = total feature weight). The
  // raw posterior of hundreds of correlated 4-gram features is ~1 for some category almost always, which
  // made NB-only confidence useless for thresholding (eval: 55 % precision at 99 % coverage). The
  // temperature never changes the ranking.
  let weight = 0;
  for (const w of feats.values()) weight += w;
  const temp = temperature === "raw" ? 1 : Math.max(1, temperature === "sqrt" ? Math.sqrt(weight) : weight);
  const max = Math.max(...logs);
  const exps = logs.map((l) => Math.exp((l - max) / temp));
  const z = exps.reduce((a, b) => a + b, 0);
  m.categories.forEach((c, i) => out.set(c, exps[i]! / z));
  return out;
}
