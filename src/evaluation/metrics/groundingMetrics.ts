export type ClaimSupportStatus =
  | 'Supported'
  | 'Partially supported'
  | 'Unsupported'
  | 'Contradicted'
  | 'Unverifiable';

export interface EvaluatedClaim {
  claim: string;
  support_status: ClaimSupportStatus;
  cited_sources: string[];
  valid_citations: number;
  total_citations: number;
}

export interface GroundingMetricsResult {
  total_claims: number;
  citation_precision: number;
  citation_coverage: number;
  unsupported_claim_rate: number;
  contradiction_rate: number;
  evidence_validity_rate: number;
}

export function computeGroundingMetrics(claims: EvaluatedClaim[]): GroundingMetricsResult {
  const total = claims.length;
  if (total === 0) {
    return {
      total_claims: 0,
      citation_precision: 1,
      citation_coverage: 1,
      unsupported_claim_rate: 0,
      contradiction_rate: 0,
      evidence_validity_rate: 1,
    };
  }

  const citedClaims = claims.filter((c) => c.cited_sources.length > 0);
  const supportedCitedClaims = citedClaims.filter(
    (c) => c.support_status === 'Supported' || c.support_status === 'Partially supported',
  );
  const supportedWithCitations = claims.filter(
    (c) =>
      c.cited_sources.length > 0 &&
      (c.support_status === 'Supported' || c.support_status === 'Partially supported'),
  );
  const unsupportedClaims = claims.filter(
    (c) => c.support_status === 'Unsupported' || c.support_status === 'Unverifiable',
  );
  const contradictedClaims = claims.filter(
    (c) => c.support_status === 'Contradicted',
  );

  const totalCitations = claims.reduce((acc, c) => acc + c.total_citations, 0);
  const validCitations = claims.reduce((acc, c) => acc + c.valid_citations, 0);

  return {
    total_claims: total,
    citation_precision:
      citedClaims.length === 0
        ? 0
        : Number((supportedCitedClaims.length / citedClaims.length).toFixed(4)),
    citation_coverage: Number((supportedWithCitations.length / total).toFixed(4)),
    unsupported_claim_rate: Number((unsupportedClaims.length / total).toFixed(4)),
    contradiction_rate: Number((contradictedClaims.length / total).toFixed(4)),
    evidence_validity_rate:
      totalCitations === 0
        ? 1
        : Number((validCitations / totalCitations).toFixed(4)),
  };
}
