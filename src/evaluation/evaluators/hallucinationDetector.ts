import type { FsContext, ReadOnlyFsGateway } from '../../fs/readOnlyFsGateway.js';
import type { EvaluationFinding, OrchestrationRun } from '../../types/contracts.js';
import {
  evaluateClaimsDeterministically,
  type ClaimInput,
} from './evidenceEvaluator.js';

export function extractAtomicClaims(responseText: string): string[] {
  return responseText
    .split(/\r?\n|(?<=[.!?])\s+/)
    .map((line) => line.replace(/^[-*]\s*/, '').replace(/\*\*/g, '').trim())
    .filter(
      (line) =>
        line.length >= 12 &&
        !line.startsWith('Verified Findings') &&
        !line.startsWith('Evidence References'),
    );
}

export function detectHallucinations(input: {
  responseText: string;
  evidenceLocators: string[];
  run?: OrchestrationRun;
  fsGateway?: ReadOnlyFsGateway;
  fsCtx?: FsContext;
  testEvidencePresent?: boolean;
}): {
  claims: ReturnType<typeof evaluateClaimsDeterministically>['evaluated'];
  metrics: ReturnType<typeof evaluateClaimsDeterministically>['metrics'];
  findings: EvaluationFinding[];
} {
  const atomicClaims = extractAtomicClaims(input.responseText);
  const normalizeLocator = (loc: string): string =>
    loc.startsWith('workspace:') ? loc : loc.split(':')[0]!;

  const externalSet = new Set(input.evidenceLocators.map(normalizeLocator));

  const claimInputs: ClaimInput[] = atomicClaims.map((claim) => {
    const contradictedBy: string[] = [];

    // Rule: never claim tests passed unless test execution evidence exists
    if (
      /\btests?\s+(passed|passing|succeeded)\b/i.test(claim) &&
      !input.testEvidencePresent
    ) {
      contradictedBy.push('missing_test_execution_evidence');
    }

    // Rule: never claim task completed when run failed or was cancelled
    if (
      input.run &&
      (input.run.status === 'failed' || input.run.status === 'cancelled') &&
      /\b(completed successfully|task succeeded|finished cleanly)\b/i.test(claim)
    ) {
      contradictedBy.push(`run_status:${input.run.status}`);
    }

    // Extract backticked file paths in claim or match against known evidence locators
    const backtickPaths = Array.from(claim.matchAll(/`([^`]+)`/g))
      .map((m) => m[1]!)
      .filter((p) => p.includes('/') || p.includes('.'));

    const citedSources = backtickPaths.map((p) => ({
      file_path: normalizeLocator(p),
    }));

    if (citedSources.length === 0) {
      for (const loc of input.evidenceLocators) {
        const cleanFile = normalizeLocator(loc);
        if (cleanFile && claim.includes(cleanFile)) {
          citedSources.push({ file_path: cleanFile });
        }
      }
    }

    // If general finding backed by run evidence locators, attach matching locators
    if (citedSources.length === 0 && input.evidenceLocators.length > 0) {
      for (const loc of input.evidenceLocators.slice(0, 2)) {
        citedSources.push({ file_path: normalizeLocator(loc) });
      }
    }

    return {
      claim,
      cited_sources: citedSources,
      ...(contradictedBy.length > 0 ? { contradicted_by: contradictedBy } : {}),
    };
  });

  const res = evaluateClaimsDeterministically({
    claims: claimInputs,
    ...(input.fsGateway ? { fsGateway: input.fsGateway } : {}),
    ...(input.fsCtx ? { fsCtx: input.fsCtx } : {}),
    knownExternalSources: externalSet,
  });

  return {
    claims: res.evaluated,
    metrics: res.metrics,
    findings: res.findings,
  };
}
