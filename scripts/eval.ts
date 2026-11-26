// Offline evaluation of the classifier: 5-fold cross-validation on the private seed data in data/.
// Prints aggregate numbers only (never titles, URLs or hosts). Run: npm run eval
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { env, pipeline, type FeatureExtractionPipeline } from "@huggingface/transformers";
import { buildClassifierContext, classify, DEFAULT_WEIGHTS, type LabeledExample, type Weights } from "../src/lib/classify/combine";
import { hostOf } from "../src/lib/classify/rules";
import { bookmarkText, categoryText } from "../src/lib/classify/text";
import { INBOX_TITLE } from "../src/lib/types";
import { normalizeUrl } from "../src/lib/url";

const ROOT = resolve(import.meta.dirname, "..");
const FOLDS = 5;
const SEED = 20261125;
const THRESHOLDS = Array.from({ length: 14 }, (_, i) => Math.round((0.3 + i * 0.05) * 100) / 100);
/** 0.92 instead of 0.90: margin, since weights and threshold are selected on the same data. */
const TARGET_PRECISION = 0.92;

interface RawItem {
  url: string;
  title: string;
  path: string;
}
interface RawCategory {
  name: string;
  description: string;
}

/** mulberry32: small seeded PRNG for a reproducible shuffle. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(xs: T[], seed: number): T[] {
  const out = xs.slice();
  const rnd = mulberry32(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

async function loadExtractor(): Promise<FeatureExtractionPipeline> {
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = resolve(ROOT, "public/models") + "/";
  const create = pipeline as unknown as (
    task: "feature-extraction",
    model: string,
    options: { dtype: "q8" },
  ) => Promise<FeatureExtractionPipeline>;
  return create("feature-extraction", "Xenova/multilingual-e5-small", { dtype: "q8" });
}

async function embedAll(run: FeatureExtractionPipeline, texts: string[]): Promise<Float32Array[]> {
  const out: Float32Array[] = [];
  for (let i = 0; i < texts.length; i += 32) {
    const res = await run(texts.slice(i, i + 32), { pooling: "mean", normalize: true });
    for (const v of res.tolist() as number[][]) out.push(Float32Array.from(v));
  }
  return out;
}

interface Pred {
  top1: boolean;
  top3: boolean;
  confidence: number;
  rule: boolean;
}

function crossValidate(items: LabeledExample[], catVecs: Map<string, Float32Array>, weights: Weights, useVec: boolean) {
  const preds: Pred[] = [];
  for (let f = 0; f < FOLDS; f++) {
    const train = items.filter((_, i) => i % FOLDS !== f);
    const test = items.filter((_, i) => i % FOLDS === f);
    const ctx = buildClassifierContext(train, catVecs, weights);
    for (const t of test) {
      const r = classify({ norm: t.norm, host: t.host, text: t.text, ...(useVec && t.vec ? { vec: t.vec } : {}) }, ctx);
      const cats = r.ranked.map((x) => x.category);
      preds.push({
        top1: cats[0] === t.category,
        top3: cats.slice(0, 3).includes(t.category),
        confidence: r.confidence,
        rule: r.source === "rule",
      });
    }
  }
  return preds;
}

const pct = (x: number) => (100 * x).toFixed(1).padStart(5) + " %";

function report(label: string, preds: Pred[]): number | undefined {
  const n = preds.length;
  const rules = preds.filter((p) => p.rule);
  console.log(`\n== ${label} (n=${n}) ==`);
  console.log(`top-1 ${pct(preds.filter((p) => p.top1).length / n)}   top-3 ${pct(preds.filter((p) => p.top3).length / n)}`);
  console.log(`rule hits ${rules.length} (${pct(rules.length / n)}), rule precision ${rules.length ? pct(rules.filter((p) => p.top1).length / rules.length) : "-"}`);
  console.log("threshold  precision  coverage  moved");
  let chosen: number | undefined;
  for (const t of THRESHOLDS) {
    const moved = preds.filter((p) => p.confidence >= t);
    const prec = moved.length ? moved.filter((p) => p.top1).length / moved.length : 1;
    if (chosen === undefined && moved.length > 0 && prec >= TARGET_PRECISION) chosen = t;
    console.log(`  ${t.toFixed(2)}     ${pct(prec)}   ${pct(moved.length / n)}  ${String(moved.length).padStart(5)}`);
  }
  console.log(`lowest threshold with precision >= ${TARGET_PRECISION}: ${chosen ?? "none"}`);
  return chosen;
}

async function main() {
  const raw = JSON.parse(readFileSync(resolve(ROOT, "data/seed-raw.json"), "utf8")) as RawItem[];
  const cats = JSON.parse(readFileSync(resolve(ROOT, "data/categories.json"), "utf8")) as RawCategory[];

  // label = top-level category; Eingang is neither training data nor a target; one example per norm
  const seen = new Set<string>();
  const items: LabeledExample[] = [];
  for (const r of raw) {
    const category = (r.path ?? "").split("/")[0] ?? "";
    if (!category || category === INBOX_TITLE) continue;
    const norm = normalizeUrl(r.url);
    if (seen.has(norm)) continue;
    seen.add(norm);
    items.push({ norm, host: hostOf(norm), text: bookmarkText({ title: r.title, url: r.url }), category });
  }
  const shuffled = shuffle(items, SEED);
  const targetCats = cats.filter((c) => c.name !== INBOX_TITLE);
  console.log(`examples ${shuffled.length}, categories ${new Set(shuffled.map((i) => i.category)).size}, described categories ${targetCats.length}, folds ${FOLDS}`);

  const t0 = Date.now();
  const run = await loadExtractor();
  const vecs = await embedAll(run, shuffled.map((i) => i.text));
  shuffled.forEach((it, i) => (it.vec = vecs[i]));
  const descVecs = await embedAll(run, targetCats.map((c) => categoryText(c)));
  const catVecs = new Map(targetCats.map((c, i) => [c.name, descVecs[i]!]));
  console.log(`embedded ${vecs.length + descVecs.length} texts in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

  const weightsArg = process.argv.find((a) => a.startsWith("--weights="));
  let weights = DEFAULT_WEIGHTS;
  if (weightsArg) {
    const parts = weightsArg.slice("--weights=".length).split(",");
    const nums = parts.map((p) => (p.trim() === "" ? NaN : Number(p)));
    if (nums.length !== 3 || !nums.every((n) => Number.isFinite(n) && n >= 0) || nums.every((n) => n === 0)) {
      console.error("--weights= needs three finite non-negative numbers knn,desc,nb (not all 0), e.g. --weights=0.6,0.15,0.25");
      process.exit(1);
    }
    weights = { knn: nums[0]!, desc: nums[1]!, nb: nums[2]! };
  }
  console.log(`weights knn ${weights.knn} desc ${weights.desc} nb ${weights.nb}`);

  const chosen = report("model (with vectors)", crossValidate(shuffled, catVecs, weights, true));
  report("fallback (no vectors: rules + naive Bayes)", crossValidate(shuffled, catVecs, weights, false));
  console.log(`\nSettings.autoThreshold := ${chosen ?? "none"}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
