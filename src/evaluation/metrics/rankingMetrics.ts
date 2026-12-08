export type RelevanceGrade = 0 | 1 | 2 | 3;

export function computeRecallAtK(
  retrieved: string[],
  relevant: Set<string>,
  k: number,
): number {
  if (relevant.size === 0) return 1;
  const topK = new Set(retrieved.slice(0, k));
  let hits = 0;
  for (const r of relevant) {
    if (topK.has(r)) hits++;
  }
  return Number((hits / relevant.size).toFixed(4));
}

export function computePrecisionAtK(
  retrieved: string[],
  relevant: Set<string>,
  k: number,
): number {
  const topK = retrieved.slice(0, k);
  if (topK.length === 0) return 0;
  let hits = 0;
  for (const item of topK) {
    if (relevant.has(item)) hits++;
  }
  return Number((hits / topK.length).toFixed(4));
}

export function computeMRR(
  queries: Array<{ retrieved: string[]; relevant: Set<string> }>,
): number {
  if (queries.length === 0) return 0;
  let sum = 0;
  for (const q of queries) {
    const idx = q.retrieved.findIndex((doc) => q.relevant.has(doc));
    if (idx !== -1) {
      sum += 1 / (idx + 1);
    }
  }
  return Number((sum / queries.length).toFixed(4));
}

export function computeNDCGAtK(
  retrieved: string[],
  grades: Map<string, RelevanceGrade>,
  k: number,
): number {
  const topK = retrieved.slice(0, k);
  const dcg = topK.reduce((acc, doc, idx) => {
    const rel = grades.get(doc) ?? 0;
    return acc + (2 ** rel - 1) / Math.log2(idx + 2);
  }, 0);

  const idealGrades = Array.from(grades.values())
    .sort((a, b) => b - a)
    .slice(0, k);
  const idcg = idealGrades.reduce<number>(
    (acc, rel, idx) => acc + (2 ** rel - 1) / Math.log2(idx + 2),
    0,
  );

  if (idcg === 0) return 0;
  return Number((dcg / idcg).toFixed(4));
}

export function computeDuplicateRate(retrieved: string[]): number {
  if (retrieved.length === 0) return 0;
  const unique = new Set(retrieved);
  return Number(((retrieved.length - unique.size) / retrieved.length).toFixed(4));
}
