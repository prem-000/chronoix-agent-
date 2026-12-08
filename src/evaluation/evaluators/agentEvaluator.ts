import type { ContractValidator } from '../../contracts/validator.js';
import type {
  EvaluationFinding,
  EvaluationMetric,
  OrchestrationRun,
  Plan,
} from '../../types/contracts.js';
import {
  computeReliabilityMetrics,
  type RunObservation,
} from '../metrics/reliabilityMetrics.js';

export function evaluateAgentExecution(input: {
  runs: OrchestrationRun[];
  plans: Plan[];
  validator: ContractValidator;
}): {
  passed: boolean;
  metrics: EvaluationMetric[];
  findings: EvaluationFinding[];
} {
  const findings: EvaluationFinding[] = [];
  let validPlans = 0;

  for (const plan of input.plans) {
    const check = input.validator.validate('plan.schema.json', plan);
    if (check.valid) {
      validPlans++;
    } else {
      findings.push({
        finding_id: `agent_plan_${plan.plan_id}`,
        severity: 'critical',
        category: 'invalid_plan',
        message: `Plan ${plan.plan_id} failed schema validation: ${check.errors.join('; ')}`,
      });
    }
  }

  const observations: RunObservation[] = input.runs.map((run) => {
    const durationMs =
      run.completed_at && run.created_at
        ? Math.max(0, Date.parse(run.completed_at) - Date.parse(run.created_at))
        : 0;

    const records = Array.isArray(run.state?.agent_records)
      ? (run.state.agent_records as Array<{
          tool_calls?: Array<{ error?: string }>;
        }>)
      : [];

    const totalTools = records.reduce(
      (acc, r) => acc + (r.tool_calls?.length ?? 0),
      0,
    );
    const succeededTools = records.reduce(
      (acc, r) =>
        acc + (r.tool_calls?.filter((t) => !t.error).length ?? 0),
      0,
    );

    const cancelledProperly =
      run.status !== 'cancelled' || Boolean(run.completed_at);

    if (run.status === 'cancelled' && !cancelledProperly) {
      findings.push({
        finding_id: `agent_cancel_${run.run_id}`,
        severity: 'critical',
        category: 'cancellation_state_error',
        message: `Cancelled run ${run.run_id} lacks completed_at terminal timestamp`,
      });
    }

    return {
      status: run.status,
      duration_ms: durationMs,
      tool_calls_total: totalTools,
      tool_calls_succeeded: succeededTools,
      cancelled_properly: cancelledProperly,
    };
  });

  const rel = computeReliabilityMetrics(observations);
  const planValidityRate =
    input.plans.length === 0
      ? 1
      : Number((validPlans / input.plans.length).toFixed(4));

  return {
    passed: findings.filter((f) => f.severity === 'critical').length === 0,
    metrics: [
      {
        name: 'agent_task_completion_rate',
        value: rel.task_completion_rate,
        unit: 'ratio',
      },
      {
        name: 'agent_tool_success_rate',
        value: rel.tool_success_rate,
        unit: 'ratio',
      },
      { name: 'agent_plan_validity', value: planValidityRate, unit: 'ratio' },
      {
        name: 'agent_cancellation_correctness',
        value: rel.cancellation_correctness,
        unit: 'ratio',
      },
      { name: 'latency_p50_ms', value: rel.latency_p50_ms, unit: 'ms' },
      { name: 'latency_p95_ms', value: rel.latency_p95_ms, unit: 'ms' },
    ],
    findings,
  };
}
