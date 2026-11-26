/** Dot product; equals cosine similarity for the normalized e5 vectors. */
export function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i]! * b[i]!;
  return s;
}

/**
 * Similarity-weighted vote of the k nearest labeled vectors; scores sum to 1. Neighbours with
 * similarity ≤ 0 do not vote. Empty map without examples (or if no neighbour has positive similarity).
 * Equal similarities are ordered by category name, then input order, so the result is deterministic.
 */
export function knnScores(
  vec: Float32Array,
  labeled: { vec: Float32Array; category: string }[],
  k = 7,
): Map<string, number> {
  const sims = labeled.map((l, i) => ({ sim: dot(vec, l.vec), category: l.category, i }));
  sims.sort((a, b) => b.sim - a.sim || a.category.localeCompare(b.category, "de") || a.i - b.i);
  const votes = new Map<string, number>();
  let total = 0;
  for (const s of sims.slice(0, k)) {
    if (s.sim <= 0) continue;
    votes.set(s.category, (votes.get(s.category) ?? 0) + s.sim);
    total += s.sim;
  }
  if (total === 0) return new Map();
  for (const [c, n] of votes) votes.set(c, n / total);
  return votes;
}
