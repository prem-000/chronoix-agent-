import type { CodingAgentResult } from '../agents/coding/codingAgent.js';
import type { Plan, PlanStep } from '../types/contracts.js';

export interface CompletionValidationResult {
  valid: boolean;
  finalPlanStatus: 'completed' | 'failed';
  reasons: string[];
}

export interface CodingCompletionValidation {
  status: 'COMPLETED' | 'FAILED' | 'BLOCKED' | 'NOT_VERIFIED';
  reasons: string[];
}

export function validateCodingTaskCompletion(
  res: CodingAgentResult,
  options: { suitabilityVerified: boolean; requireCliVerification: boolean },
): CodingCompletionValidation {
  const reasons: string[] = [];

  if (!options.suitabilityVerified) {
    reasons.push('Repository suitability was not verified');
  }
  if (!res.stages.some((s) => s.stage === 'clone' && s.status === 'COMPLETED')) {
    reasons.push('Repository clone did not complete');
  }
  if (!res.stages.some((s) => s.stage === 'install' && s.status === 'COMPLETED')) {
    reasons.push('Dependency installation did not complete');
  }
  if (!res.stages.some((s) => s.stage === 'baseline_test' && s.status === 'COMPLETED')) {
    reasons.push('Baseline tests did not pass');
  }
  if (!res.model_invocations.some((m) => m.status === 'succeeded' || m.status === 'completed')) {
    reasons.push('No successful LLM code-generation invocation recorded');
  }
  if (res.modified_upstream_files.length === 0 || !res.generated_patch_diff.trim()) {
    reasons.push('No genuine LLM-generated upstream source modification or diff recorded');
  }
  if (!res.stages.some((s) => s.stage === 'test' && s.status === 'COMPLETED')) {
    reasons.push('Post-change test suite did not pass');
  }
  // Earlier persisted autonomous records represented the focused regression
  // run as `test`; current records expose it as `regression_test`.
  if (
    res.created_test_files.length > 0 &&
    !res.stages.some(
      (s) =>
        (s.stage === 'regression_test' || s.stage === 'test') &&
        s.status === 'COMPLETED',
    )
  ) {
    reasons.push('Generated regression tests did not pass');
  }
  // Quality was introduced with the explicit Phase 14 stage. Do not rewrite
  // historical evidence records that pre-date it.
  if (
    res.stages.some((s) => s.stage === 'quality') &&
    !res.stages.some((s) => s.stage === 'quality' && s.status === 'COMPLETED')
  ) {
    reasons.push('Post-change quality/build validation did not pass');
  }
  if (
    options.requireCliVerification &&
    !res.stages.some((s) => s.stage === 'cli_verify' && s.status === 'COMPLETED')
  ) {
    reasons.push('Installed CLI verification did not pass');
  }
  if (!res.cleanup_verified || !res.workspace_integrity_verified) {
    reasons.push('Temporary directory cleanup or workspace integrity was not verified');
  }

  return {
    status: reasons.length === 0 ? 'COMPLETED' : 'FAILED',
    reasons,
  };
}

const EXECUTABLE_AGENTS = new Set<PlanStep['agent']>(['workspace', 'research', 'execution']);
const EXECUTABLE_TITLE_RE =
  /\b(clone|install|implement|pytest|vitest|build|compile|cleanup)\b|\bverify\s+(?:cli|installed|tests?|build|execution)\b|\brun\s+tests?\b/i;

/**
 * Centralized completion validator.
 * Ensures a plan is NEVER marked 'completed' if any required or executable step
 * was skipped, blocked, failed, not_executed, not_verified, or left pending/in_progress.
 */
export function validatePlanCompletion(plan: Plan): CompletionValidationResult {
  const reasons: string[] = [];

  for (const step of plan.steps) {
    const isRequiredStep =
      EXECUTABLE_AGENTS.has(step.agent) || EXECUTABLE_TITLE_RE.test(step.title);

    if (
      step.status === 'failed' ||
      step.status === 'blocked' ||
      step.status === 'not_executed' ||
      step.status === 'not_verified' ||
      step.status === 'pending' ||
      step.status === 'in_progress'
    ) {
      reasons.push(`Step ${step.index} ("${step.title}", agent=${step.agent}) has status "${step.status}"`);
      continue;
    }

    if (step.status === 'skipped' && isRequiredStep) {
      reasons.push(`Required step ${step.index} ("${step.title}", agent=${step.agent}) was skipped`);
    }
  }

  if (!plan.steps.some((s) => s.status === 'completed')) {
    reasons.push('Plan has zero completed steps');
  }

  return {
    valid: reasons.length === 0,
    finalPlanStatus: reasons.length === 0 ? 'completed' : 'failed',
    reasons,
  };
}
