export interface RunObservation {
  status: 'completed' | 'failed' | 'cancelled' | 'running' | 'queued';
  duration_ms: number;
  timed_out?: boolean;
  retries?: number;
  tool_calls_total?: number;
  tool_calls_succeeded?: number;
  cancelled_properly?: boolean;
}

export interface ReliabilityMetricsResult {
  total_runs: number;
  task_completion_rate: number;
  failure_rate: number;
  timeout_rate: number;
  tool_success_rate: number;
  retry_rate: number;
  cancellation_correctness: number;
  latency_p50_ms: number;
  latency_p95_ms: number;
  latency_p99_ms: number;
}

export function computePercentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[idx] ?? 0;
}

export function computeReliabilityMetrics(
  runs: RunObservation[],
): ReliabilityMetricsResult {
  const total = runs.length;
  if (total === 0) {
    return {
      total_runs: 0,
      task_completion_rate: 1,
      failure_rate: 0,
      timeout_rate: 0,
      tool_success_rate: 1,
      retry_rate: 0,
      cancellation_correctness: 1,
      latency_p50_ms: 0,
      latency_p95_ms: 0,
      latency_p99_ms: 0,
    };
  }

  const completed = runs.filter((r) => r.status === 'completed').length;
  const failed = runs.filter((r) => r.status === 'failed').length;
  const timedOut = runs.filter((r) => r.timed_out).length;
  const retried = runs.filter((r) => (r.retries ?? 0) > 0).length;

  const cancelledRuns = runs.filter((r) => r.status === 'cancelled');
  const cancelledCorrectly = cancelledRuns.filter(
    (r) => r.cancelled_properly !== false,
  ).length;

  const totalTools = runs.reduce((acc, r) => acc + (r.tool_calls_total ?? 0), 0);
  const succeededTools = runs.reduce(
    (acc, r) => acc + (r.tool_calls_succeeded ?? 0),
    0,
  );
  const latencies = runs.map((r) => r.duration_ms);

  return {
    total_runs: total,
    task_completion_rate: Number((completed / total).toFixed(4)),
    failure_rate: Number((failed / total).toFixed(4)),
    timeout_rate: Number((timedOut / total).toFixed(4)),
    tool_success_rate:
      totalTools === 0 ? 1 : Number((succeededTools / totalTools).toFixed(4)),
    retry_rate: Number((retried / total).toFixed(4)),
    cancellation_correctness:
      cancelledRuns.length === 0
        ? 1
        : Number((cancelledCorrectly / cancelledRuns.length).toFixed(4)),
    latency_p50_ms: computePercentile(latencies, 50),
    latency_p95_ms: computePercentile(latencies, 95),
    latency_p99_ms: computePercentile(latencies, 99),
  };
}
