import type {
  EvaluationFinding,
  EvaluationMetric,
  GitHubResearchReport,
} from '../../types/contracts.js';

export function evaluateGitHubReport(report: GitHubResearchReport): {
  passed: boolean;
  metrics: EvaluationMetric[];
  findings: EvaluationFinding[];
} {
  const findings: EvaluationFinding[] = [];

  // 1. README-only claims must not be marked 'verified'
  for (const ev of report.evidence) {
    if (ev.strength === 'readme_mention' && ev.status === 'verified') {
      findings.push({
        finding_id: `gh_readme_${ev.evidence_id}`,
        severity: 'critical',
        category: 'readme_overclaim',
        evidence_refs: [ev.evidence_id],
        message: `README mention in ${ev.repository} was improperly marked verified`,
      });
    }
  }

  // 2. Archived repositories must not be classified as Recently active or Active
  for (const repo of report.repositories) {
    if (
      repo.archived &&
      (repo.freshness.classification === 'Recently active' ||
        repo.freshness.classification === 'Active')
    ) {
      findings.push({
        finding_id: `gh_arch_${repo.full_name}`,
        severity: 'critical',
        category: 'archived_freshness_error',
        evidence_refs: [repo.html_url],
        message: `Archived repository ${repo.full_name} was classified as ${repo.freshness.classification}`,
      });
    }
  }

  // 3. Missing dependency evidence must not produce Compatible overall_status
  for (const compat of report.compatibility) {
    const hasManifest = report.evidence.some(
      (e) =>
        e.repository === compat.repository &&
        (e.strength === 'dependency_manifest' || e.strength === 'lockfile_entry'),
    );
    if (!hasManifest && compat.overall_status === 'Compatible') {
      findings.push({
        finding_id: `gh_compat_${compat.repository}`,
        severity: 'critical',
        category: 'unsupported_compatibility',
        evidence_refs: [compat.repository],
        message: `${compat.repository} marked Compatible without manifest/lockfile evidence`,
      });
    }
  }

  const criticalCount = findings.filter((f) => f.severity === 'critical').length;
  const verifiedEvRatio =
    report.evidence.length === 0
      ? 0
      : Number(
          (
            report.evidence.filter((e) => e.status === 'verified').length /
            report.evidence.length
          ).toFixed(4),
        );

  return {
    passed: criticalCount === 0,
    metrics: [
      {
        name: 'github_verified_evidence_ratio',
        value: verifiedEvRatio,
        unit: 'ratio',
      },
      {
        name: 'github_critical_findings',
        value: criticalCount,
        unit: 'count',
      },
    ],
    findings,
  };
}
