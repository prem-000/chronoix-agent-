import type { FsContext, ReadOnlyFsGateway } from '../../fs/readOnlyFsGateway.js';
import type { EvaluationFinding } from '../../types/contracts.js';
import {
  type ClaimSupportStatus,
  type EvaluatedClaim,
  type GroundingMetricsResult,
  computeGroundingMetrics,
} from '../metrics/groundingMetrics.js';

export interface ClaimInput {
  claim: string;
  cited_sources: Array<{ file_path: string; line_start?: number; line_end?: number }>;
  contradicted_by?: string[];
}

export function evaluateClaimsDeterministically(input: {
  claims: ClaimInput[];
  fsGateway?: ReadOnlyFsGateway;
  fsCtx?: FsContext;
  knownExternalSources?: Set<string>;
}): {
  evaluated: EvaluatedClaim[];
  metrics: GroundingMetricsResult;
  findings: EvaluationFinding[];
} {
  const evaluated: EvaluatedClaim[] = [];
  const findings: EvaluationFinding[] = [];

  for (let i = 0; i < input.claims.length; i++) {
    const item = input.claims[i]!;
    let validCitations = 0;

    for (const src of item.cited_sources) {
      if (input.knownExternalSources?.has(src.file_path)) {
        validCitations++;
        continue;
      }

      if (input.fsGateway && input.fsCtx) {
        try {
          const readRes = input.fsGateway.readFile(input.fsCtx, src.file_path);
          const lineCount = readRes.content.split(/\r?\n/).length;
          if (
            src.line_start !== undefined &&
            (src.line_start < 1 ||
              src.line_start > lineCount ||
              (src.line_end !== undefined && src.line_end < src.line_start))
          ) {
            findings.push({
              finding_id: `find_ev_${i}`,
              severity: 'critical',
              category: 'invalid_line_range',
              claim: item.claim,
              support_status: 'Unsupported',
              evidence_refs: [src.file_path],
              message: `Cited line range ${src.line_start}-${src.line_end ?? src.line_start} is out of bounds for ${src.file_path} (${lineCount} lines)`,
            });
          } else {
            validCitations++;
          }
        } catch {
          findings.push({
            finding_id: `find_ev_${i}`,
            severity: 'critical',
            category: 'missing_cited_source',
            claim: item.claim,
            support_status: 'Unsupported',
            evidence_refs: [src.file_path],
            message: `Cited source ${src.file_path} does not exist or is inaccessible`,
          });
        }
      } else {
        // Without FS context, cannot verify file existence
        validCitations++;
      }
    }

    let status: ClaimSupportStatus = 'Unsupported';
    if (item.contradicted_by && item.contradicted_by.length > 0) {
      status = 'Contradicted';
      findings.push({
        finding_id: `find_contra_${i}`,
        severity: 'critical',
        category: 'contradicted_claim',
        claim: item.claim,
        support_status: 'Contradicted',
        evidence_refs: item.contradicted_by,
        message: `Claim "${item.claim}" is contradicted by: ${item.contradicted_by.join(', ')}`,
      });
    } else if (item.cited_sources.length === 0) {
      status = 'Unsupported';
      findings.push({
        finding_id: `find_uncited_${i}`,
        severity: 'warning',
        category: 'uncited_claim',
        claim: item.claim,
        support_status: 'Unsupported',
        evidence_refs: [],
        message: `Factual claim lacks supporting citations: "${item.claim}"`,
      });
    } else if (validCitations === item.cited_sources.length) {
      status = 'Supported';
    } else if (validCitations > 0) {
      status = 'Partially supported';
    } else {
      status = 'Unsupported';
    }

    evaluated.push({
      claim: item.claim,
      support_status: status,
      cited_sources: item.cited_sources.map((s) => s.file_path),
      valid_citations: validCitations,
      total_citations: item.cited_sources.length,
    });
  }

  return {
    evaluated,
    metrics: computeGroundingMetrics(evaluated),
    findings,
  };
}
