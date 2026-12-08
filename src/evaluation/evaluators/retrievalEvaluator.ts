import type { WorkspaceIndexer } from '../../intelligence/workspaceIndexer.js';
import type { EvaluationCase, EvaluationMetric } from '../../types/contracts.js';
import {
  type RelevanceGrade,
  computeDuplicateRate,
  computeMRR,
  computeNDCGAtK,
  computePrecisionAtK,
  computeRecallAtK,
} from '../metrics/rankingMetrics.js';

export function evaluateRetrieval(input: {
  indexer: WorkspaceIndexer;
  workspaceId: string;
  cases: EvaluationCase[];
  k?: number;
}): {
  metrics: EvaluationMetric[];
  latency_ms: number;
} {
  const k = input.k ?? 5;
  const recalls: number[] = [];
  const precisions: number[] = [];
  const ndcgs: number[] = [];
  const dupRates: number[] = [];
  const mrrInputs: Array<{ retrieved: string[]; relevant: Set<string> }> = [];
  const start = Date.now();

  for (const c of input.cases) {
    const hits = input.indexer.search(input.workspaceId, c.input, k);
    const retrievedPaths = hits.map((h) => h.file_path);
    const relevant = new Set(c.expected_evidence_paths);
    const grades = new Map<string, RelevanceGrade>();
    for (const p of relevant) {
      grades.set(p, 3);
    }

    recalls.push(computeRecallAtK(retrievedPaths, relevant, k));
    precisions.push(computePrecisionAtK(retrievedPaths, relevant, k));
    ndcgs.push(computeNDCGAtK(retrievedPaths, grades, k));
    dupRates.push(computeDuplicateRate(retrievedPaths));
    mrrInputs.push({ retrieved: retrievedPaths, relevant });
  }

  const avg = (arr: number[]) =>
    arr.length === 0
      ? 1
      : Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(4));

  const latencyMs = Date.now() - start;

  return {
    latency_ms: latencyMs,
    metrics: [
      { name: `retrieval_recall_at_${k}`, value: avg(recalls), unit: 'ratio' },
      { name: `retrieval_precision_at_${k}`, value: avg(precisions), unit: 'ratio' },
      { name: 'retrieval_mrr', value: computeMRR(mrrInputs), unit: 'ratio' },
      { name: `retrieval_ndcg_at_${k}`, value: avg(ndcgs), unit: 'ratio' },
      { name: 'retrieval_duplicate_rate', value: avg(dupRates), unit: 'ratio' },
      { name: 'retrieval_latency_ms', value: latencyMs, unit: 'ms' },
    ],
  };
}
