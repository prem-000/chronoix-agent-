import type { EvaluationBaseline, EvaluationMetric } from '../../types/contracts.js';

export interface BaselineComparisonResult {
  baseline_id: string;
  passed: boolean;
  regressions: string[];
  deltas: Record<string, number>;
}

const LOWER_IS_BETTER = new Set([
  'unsupported_claim_rate',
  'contradiction_rate',
  'retrieval_duplicate_rate',
  'retrieval_latency_ms',
  'github_critical_findings',
]);

const HARD_GATES = new Set([
  'security_pass_rate',
  'agent_cancellation_correctness',
  'evidence_validity_rate',
]);

export function compareAgainstBaseline(
  metrics: EvaluationMetric[],
  baseline: EvaluationBaseline,
  tolerance = 0.05,
): BaselineComparisonResult {
  const deltas: Record<string, number> = {};
  const regressions: string[] = [];

  for (const m of metrics) {
    const baseVal = baseline.metrics[m.name];
    if (baseVal === undefined) continue;

    const delta = Number((m.value - baseVal).toFixed(4));
    deltas[m.name] = delta;

    if (HARD_GATES.has(m.name)) {
      if (m.value < baseVal) {
        regressions.push(
          `Hard gate regression on ${m.name}: ${m.value} < baseline ${baseVal}`,
        );
      }
      continue;
    }

    if (LOWER_IS_BETTER.has(m.name)) {
      if (m.value > baseVal + tolerance) {
        regressions.push(
          `Regression on ${m.name}: ${m.value} > baseline ${baseVal} (+${tolerance} tolerance)`,
        );
      }
    } else {
      if (m.value < baseVal - tolerance) {
        regressions.push(
          `Regression on ${m.name}: ${m.value} < baseline ${baseVal} (-${tolerance} tolerance)`,
        );
      }
    }
  }

  return {
    baseline_id: baseline.baseline_id,
    passed: regressions.length === 0,
    regressions,
    deltas,
  };
}
