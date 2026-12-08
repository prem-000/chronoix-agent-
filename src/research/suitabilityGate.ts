import type { GitHubEvidence, GitHubRepository } from '../types/contracts.js';

export interface SuitabilityGateResult {
  suitable: boolean;
  reasons: string[];
  has_cli_entrypoint: boolean;
  has_tests: boolean;
  has_license: boolean;
  recently_maintained: boolean;
}

export function isCliTaskRequest(query: string): boolean {
  return /\b(cli|command[- ]line|console_scripts|typer|click|argparse)\b/i.test(query);
}

/**
 * Strict suitability gate before a repository can be selected for autonomous
 * CLI development tasks. Rejects archived/stale, unlicensed, or non-CLI libraries.
 */
export function evaluateRepositorySuitability(input: {
  repo: GitHubRepository;
  evidence: GitHubEvidence[];
  query: string;
  manifestContent?: string;
  rootEntries?: string[];
}): SuitabilityGateResult {
  const { repo, evidence, query, manifestContent = '', rootEntries = [] } = input;
  const reasons: string[] = [];
  const requireCli = isCliTaskRequest(query);

  const recentlyMaintained =
    !repo.archived &&
    (repo.freshness.classification === 'Recently active' ||
      repo.freshness.classification === 'Active');
  if (!recentlyMaintained) {
    reasons.push(
      `Repository freshness is "${repo.freshness.classification}" (archived=${repo.archived})`,
    );
  }

  const hasLicense = Boolean(repo.license && repo.license.trim().length > 0);
  if (!hasLicense) {
    reasons.push('Repository has no recognized open-source license');
  }

  const repoEvidence = evidence.filter((e) => e.repository === repo.full_name);
  const hasVerifiedSourceOrManifest = repoEvidence.some(
    (e) =>
      e.status === 'verified' &&
      (e.strength === 'dependency_manifest' ||
        e.strength === 'source_usage' ||
        e.strength === 'config_file'),
  );
  if (!hasVerifiedSourceOrManifest) {
    reasons.push('No verified manifest or source implementation evidence found');
  }

  const lowerManifest = manifestContent.toLowerCase();
  const lowerEntries = rootEntries.map((e) => e.toLowerCase());
  const hasTests =
    lowerEntries.some((e) => e === 'tests' || e === 'test') ||
    lowerManifest.includes('pytest') ||
    lowerManifest.includes('vitest') ||
    lowerManifest.includes('jest');
  if (!hasTests) {
    reasons.push('No test directory or test runner configuration verified');
  }

  const hasCliEntrypoint =
    lowerManifest.includes('[project.scripts]') ||
    lowerManifest.includes('console_scripts') ||
    lowerManifest.includes('"bin"') ||
    lowerManifest.includes('typer') ||
    lowerManifest.includes('click') ||
    lowerEntries.some((e) => e === 'cli.py' || e === '__main__.py') ||
    repoEvidence.some((e) => /cli\.py|__main__\.py|console_scripts|\[project\.scripts\]/i.test(e.file_path + ' ' + e.claim));

  if (requireCli && !hasCliEntrypoint) {
    reasons.push('Repository lacks a verified CLI entry point ([project.scripts], console_scripts, bin, or cli module)');
  }

  return {
    suitable: reasons.length === 0,
    reasons,
    has_cli_entrypoint: hasCliEntrypoint,
    has_tests: hasTests,
    has_license: hasLicense,
    recently_maintained: recentlyMaintained,
  };
}
