import { INBOX_TITLE } from "../types";
import { dot, knnScores } from "./knn";
import { nbScores, trainNB, type NBModel, type NBTemperature } from "./nb";
import { deriveDomainRules } from "./rules";

/** A bookmark that sits in a category folder (never Eingang). `text` = bookmarkText, `host` = hostOf(norm). */
export interface LabeledExample {
  norm: string;
  host: string;
  text: string;
  /** top-level category name */
  category: string;
  vec?: Float32Array;
}

export interface Weights {
  knn: number;
  desc: number;
  nb: number;
}

export const DEFAULT_WEIGHTS: Weights = { knn: 0.6, desc: 0.15, nb: 0.25 };

/** Confidence of a domain-rule hit. */
export const RULE_CONFIDENCE = 0.95;
/** Softmax temperature turning category-description similarities into a distribution. */
export const DESC_TEMPERATURE = 0.05;
/**
 * NB temperature inside the model blend: sqrt keeps NB's sharper votes (eval top-1 64.5 % vs 61.1 % with
 * "mean"); the vector-free fallback uses the calibrated "mean" NB so its confidence stays honest.
 */
export const BLEND_NB_TEMPERATURE: NBTemperature = "sqrt";

export interface ClassifierContext {
  labeled: LabeledExample[];
  /** host → category, derived from `labeled` */
  rules: Map<string, string>;
  nb: NBModel;
  /** e5 vectors of categoryText per category */
  categoryVecs: Map<string, Float32Array>;
  weights: Weights;
  /** labeled examples that have a vector (kNN candidates) */
  withVec: { vec: Float32Array; category: string }[];
}

/** Builds the context from the labeled bookmarks (Eingang is dropped) and the category description vectors. */
export function buildClassifierContext(
  labeled: LabeledExample[],
  categoryVecs: Map<string, Float32Array>,
  weights: Weights = DEFAULT_WEIGHTS,
): ClassifierContext {
  const ls = labeled.filter((l) => l.category !== INBOX_TITLE);
  return {
    labeled: ls,
    rules: deriveDomainRules(ls),
    nb: trainNB(ls),
    categoryVecs: new Map([...categoryVecs].filter(([c]) => c !== INBOX_TITLE)),
    weights,
    withVec: ls.flatMap((l) => (l.vec ? [{ vec: l.vec, category: l.category }] : [])),
  };
}

/** Softmax of cosine similarity to each category description (temperature 0.05); sums to 1. */
function descScores(vec: Float32Array, categoryVecs: Map<string, Float32Array>): Map<string, number> {
  const out = new Map<string, number>();
  if (categoryVecs.size === 0) return out;
  // sorted, so float sums never depend on Map insertion order
  const sims = [...categoryVecs]
    .sort(([a], [b]) => a.localeCompare(b, "de"))
    .map(([c, v]) => [c, dot(vec, v) / DESC_TEMPERATURE] as const);
  const max = Math.max(...sims.map(([, s]) => s));
  let z = 0;
  for (const [c, s] of sims) {
    const e = Math.exp(s - max);
    out.set(c, e);
    z += e;
  }
  for (const [c, e] of out) out.set(c, e / z);
  return out;
}

/** Weighted sum of score maps; empty maps are left out and the remaining weights renormalized. */
function blend(parts: [number, Map<string, number>][]): Map<string, number> {
  const used = parts.filter(([w, m]) => w > 0 && m.size > 0);
  const wsum = used.reduce((a, [w]) => a + w, 0);
  const out = new Map<string, number>();
  for (const [w, m] of used) for (const [c, s] of m) out.set(c, (out.get(c) ?? 0) + (w / wsum) * s);
  return out;
}

const rank = (m: Map<string, number>): { category: string; score: number }[] =>
  [...m]
    .map(([category, score]) => ({ category, score }))
    .sort((a, b) => b.score - a.score || a.category.localeCompare(b.category, "de"));

/**
 * Ranks the top-level categories for one bookmark. Pure and synchronous.
 * - Domain rule hit → rule category first with score = confidence = 0.95; the other categories share
 *   0.05 in proportion to their model scores; `source: "rule"`.
 * - With a vector → blend `knn·kNN + desc·descSim + nb·NB(sqrt temperature)`; `source: "model"`.
 * - Without a vector (model not available) → calibrated NB only (mean temperature); `source: "fallback"`.
 * Each signal is a distribution summing to 1, so the scores sum to 1 and the confidence (non-rule) is
 * the top category's share of the total. Equal scores are ordered by category name (localeCompare "de"),
 * so every device decides the same.
 *
 * Confidence caps: a rule hit is exactly 0.95. A model blend reaches at most
 * `knn + desc·max(descSim) + nb·max(NB)`; the description softmax over many categories rarely puts much
 * more than half on one category, so blends almost never reach 0.95 (eval: from 0.90 on only rule hits
 * remain). The calibrated fallback NB averages log-likelihoods per feature and stays near uniform unless
 * the text is clearly one category's (eval: at 0.5 only 1.4 % of bookmarks move on NB alone), so
 * without the model practically only rule hits are auto-moved and the rest go to Eingang.
 */
export function classify(
  input: { norm: string; host: string; text: string; vec?: Float32Array },
  ctx: ClassifierContext,
): { ranked: { category: string; score: number }[]; confidence: number; source: "rule" | "model" | "fallback" } {
  const w = ctx.weights;
  const scores = input.vec
    ? blend([
        [w.knn, knnScores(input.vec, ctx.withVec)],
        [w.desc, descScores(input.vec, ctx.categoryVecs)],
        [w.nb, nbScores(ctx.nb, input.text, BLEND_NB_TEMPERATURE)],
      ])
    : nbScores(ctx.nb, input.text);
  const ruleCat = input.host ? ctx.rules.get(input.host) : undefined;
  if (ruleCat !== undefined) {
    const rest = [...scores].filter(([c]) => c !== ruleCat);
    const restSum = rest.reduce((a, [, s]) => a + s, 0);
    const ruled = new Map<string, number>([[ruleCat, RULE_CONFIDENCE]]);
    for (const [c, s] of rest) ruled.set(c, restSum > 0 ? ((1 - RULE_CONFIDENCE) * s) / restSum : 0);
    return { ranked: rank(ruled), confidence: RULE_CONFIDENCE, source: "rule" };
  }
  const ranked = rank(scores);
  return { ranked, confidence: ranked[0]?.score ?? 0, source: input.vec ? "model" : "fallback" };
}

export type ClassifyResult = ReturnType<typeof classify>;
