import { describe, expect, it } from "vitest";
import { deriveDomainRules, hostOf } from "../src/lib/classify/rules";
import { knnScores } from "../src/lib/classify/knn";
import { nbScores, trainNB } from "../src/lib/classify/nb";
import { buildClassifierContext, classify, type LabeledExample } from "../src/lib/classify/combine";
import { bookmarkText } from "../src/lib/classify/text";
import { DEFAULT_SETTINGS } from "../src/lib/settings";
import { normalizeUrl } from "../src/lib/url";

const ex = (url: string, title: string, category: string, vec?: number[]): LabeledExample => {
  const norm = normalizeUrl(url);
  return { norm, host: hostOf(norm), text: bookmarkText({ title, url }), category, ...(vec ? { vec: v(vec) } : {}) };
};
const v = (xs: number[]): Float32Array => {
  const n = Math.hypot(...xs) || 1;
  return Float32Array.from(xs.map((x) => x / n));
};
const input = (url: string, title: string, vec?: number[]) => {
  const norm = normalizeUrl(url);
  return { norm, host: hostOf(norm), text: bookmarkText({ title, url }), ...(vec ? { vec: v(vec) } : {}) };
};
const sum = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);

describe("hostOf", () => {
  it("returns the hostname of a normalized url, empty for non-web urls", () => {
    expect(hostOf("https://docs.example.org/a")).toBe("docs.example.org");
    expect(hostOf("javascript:void(0)")).toBe("");
    expect(hostOf("not a url")).toBe("");
  });
});

describe("deriveDomainRules", () => {
  const l = (host: string, category: string, i: number) => ({ norm: `https://${host}/p${i}`, category });

  it("derives a rule at 3 of 3", () => {
    const rules = deriveDomainRules([l("a.example", "KI", 1), l("a.example", "KI", 2), l("a.example", "KI", 3)]);
    expect(rules.get("a.example")).toBe("KI");
  });

  it("does not derive a rule at 2 of 2", () => {
    expect(deriveDomainRules([l("a.example", "KI", 1), l("a.example", "KI", 2)]).size).toBe(0);
  });

  it("does not derive a rule at a 2-1-1 split of 4", () => {
    const rules = deriveDomainRules([
      l("a.example", "KI", 1),
      l("a.example", "KI", 2),
      l("a.example", "News", 3),
      l("a.example", "Shop", 4),
    ]);
    expect(rules.size).toBe(0);
  });

  it("ignores non-web urls", () => {
    const js = [1, 2, 3].map(() => ({ norm: "javascript:void(0)", category: "Tools" }));
    expect(deriveDomainRules(js).size).toBe(0);
  });
});

describe("knnScores", () => {
  it("picks the majority of the nearest neighbours and sums to 1", () => {
    const labeled = [
      { vec: v([1, 0.1]), category: "A" },
      { vec: v([1, 0.2]), category: "A" },
      { vec: v([1, 0.15]), category: "B" },
      { vec: v([0, 1]), category: "B" },
      { vec: v([0.1, 1]), category: "B" },
    ];
    const s = knnScores(v([1, 0.12]), labeled, 3);
    expect(s.get("A")!).toBeGreaterThan(s.get("B")!);
    expect(sum(s)).toBeCloseTo(1, 10);
  });

  it("returns an empty map without examples", () => {
    expect(knnScores(v([1, 0]), []).size).toBe(0);
  });
});

describe("naive Bayes", () => {
  it("scores the category whose words match highest and sums to 1", () => {
    const m = trainNB([
      { text: bookmarkText({ title: "Machine learning models", url: "https://ml.example/a" }), category: "KI" },
      { text: bookmarkText({ title: "Neural network training", url: "https://nn.example/b" }), category: "KI" },
      { text: bookmarkText({ title: "Cheap shoes sale", url: "https://shop.example/c" }), category: "Shop" },
    ]);
    const s = nbScores(m, bookmarkText({ title: "Training neural models", url: "https://other.example/x" }));
    expect(s.get("KI")!).toBeGreaterThan(s.get("Shop")!);
    expect(sum(s)).toBeCloseTo(1, 10);
  });
});

describe("classify", () => {
  const labeled = [
    ex("https://ml.example/a", "Machine learning models", "KI", [1, 0, 0]),
    ex("https://nn.example/b", "Neural network training", "KI", [0.9, 0.1, 0]),
    ex("https://shop.example/c", "Cheap shoes sale", "Shop", [0, 1, 0]),
    ex("https://shop2.example/d", "Buy jackets online", "Shop", [0.1, 0.9, 0]),
  ];
  const catVecs = new Map([
    ["KI", v([1, 0, 0])],
    ["Shop", v([0, 1, 0])],
  ]);
  const ctx = buildClassifierContext(labeled, catVecs);

  it("uses the model when a vector is given", () => {
    const r = classify(input("https://x.example/y", "Deep learning", [1, 0.05, 0]), ctx);
    expect(r.source).toBe("model");
    expect(r.ranked[0]!.category).toBe("KI");
    expect(r.confidence).toBe(r.ranked[0]!.score);
    expect(r.ranked.reduce((a, b) => a + b.score, 0)).toBeCloseTo(1, 10);
  });

  it("falls back to naive Bayes without a vector", () => {
    const r = classify(input("https://x.example/y", "Cheap jackets sale"), ctx);
    expect(r.source).toBe("fallback");
    expect(r.ranked[0]!.category).toBe("Shop");
  });

  it("gives a domain rule precedence with confidence 0.95", () => {
    const withRule = buildClassifierContext(
      [
        ...labeled,
        ex("https://rules.example/1", "one", "Shop"),
        ex("https://rules.example/2", "two", "Shop"),
        ex("https://rules.example/3", "three", "Shop"),
      ],
      catVecs,
    );
    const r = classify(input("https://rules.example/new", "Machine learning", [1, 0, 0]), withRule);
    expect(r.source).toBe("rule");
    expect(r.confidence).toBe(0.95);
    expect(r.ranked[0]).toEqual({ category: "Shop", score: 0.95 });
    expect(r.ranked.reduce((a, b) => a + b.score, 0)).toBeCloseTo(1, 10);
  });

  it("still applies domain rules when the model is unavailable (no vector)", () => {
    const withRule = buildClassifierContext(
      [1, 2, 3].map((i) => ex(`https://rules.example/${i}`, `page ${i}`, "Shop")).concat(labeled),
      catVecs,
    );
    const r = classify(input("https://rules.example/new", "Machine learning"), withRule);
    expect(r.source).toBe("rule");
    expect(r.ranked[0]!.category).toBe("Shop");
  });

  it("breaks equal scores alphabetically", () => {
    const tie = buildClassifierContext(
      [],
      new Map([
        ["Zeta", v([1, 1])],
        ["Alpha", v([1, 1])],
        ["Mitte", v([1, 1])],
      ]),
    );
    const r = classify(input("https://x.example/", "anything", [1, 1]), tie);
    expect(r.ranked.map((x) => x.category)).toEqual(["Alpha", "Mitte", "Zeta"]);
  });

  it("is deterministic", () => {
    const i = input("https://x.example/y", "Deep learning", [0.5, 0.5, 0.1]);
    expect(classify(i, ctx)).toEqual(classify(i, ctx));
    const f = input("https://x.example/y", "Deep learning");
    expect(classify(f, ctx)).toEqual(classify(f, ctx));
  });

  it("never learns from Eingang", () => {
    const c = buildClassifierContext([ex("https://in.example/a", "Inbox item", "Eingang", [1, 0, 0])], new Map());
    expect(c.labeled).toHaveLength(0);
    const r = classify(input("https://in.example/b", "Inbox item", [1, 0, 0]), c);
    expect(r).toEqual({ ranked: [], confidence: 0, source: "model" });
  });

  it("is independent of the order of labeled examples and category vectors", () => {
    const perm = [labeled[2]!, labeled[0]!, labeled[3]!, labeled[1]!];
    const permVecs = new Map([...catVecs].reverse());
    const ctx2 = buildClassifierContext(perm, permVecs);
    for (const i of [
      input("https://x.example/y", "Deep learning", [0.5, 0.5, 0.1]),
      input("https://x.example/y", "Cheap jackets"),
    ]) {
      expect(classify(i, ctx2)).toEqual(classify(i, ctx));
    }
  });
});

describe("fallback safety without the model (Review Focus 5)", () => {
  const labeled = [
    ex("https://ml.example/a", "Machine learning models", "KI"),
    ex("https://nn.example/b", "Neural network training", "KI"),
    ex("https://shop.example/c", "Cheap shoes sale", "Shop"),
    ex("https://shop2.example/d", "Buy jackets online", "Shop"),
    ex("https://news.example/e", "Daily world headlines", "News"),
    ex("https://paper.example/f", "Politics and economy report", "News"),
    ex("https://rules.example/1", "one", "Shop"),
    ex("https://rules.example/2", "two", "Shop"),
    ex("https://rules.example/3", "three", "Shop"),
  ];
  const ctx = buildClassifierContext(labeled, new Map());

  it("keeps a weak naive-Bayes-only guess below the auto threshold, so it goes to Eingang", () => {
    // raw softmax gives ~0.94 here and sqrt temperature ~0.53; the calibrated NB stays low
    const r = classify(input("https://unknown.example/x", "My page"), ctx);
    expect(r.source).toBe("fallback");
    expect(r.confidence).toBeLessThan(DEFAULT_SETTINGS.autoThreshold);
  });

  it("auto-moves a rule hit without a vector", () => {
    const r = classify(input("https://rules.example/new", "My page"), ctx);
    expect(r.source).toBe("rule");
    expect(r.confidence).toBeGreaterThanOrEqual(DEFAULT_SETTINGS.autoThreshold);
  });
});
