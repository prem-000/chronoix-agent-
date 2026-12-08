import type {
  GitHubCompatibility,
  GitHubEvidence,
  GitHubRepository,
} from '../../types/contracts.js';
import { SCHEMA_VERSION } from '../../utils/runtime.js';

export function analyzeCompatibility(input: {
  repo: GitHubRepository;
  evidence: GitHubEvidence[];
  requiredTechnologies: string[];
  workspaceStack?: string[];
}): GitHubCompatibility {
  const { repo, evidence, requiredTechnologies, workspaceStack = [] } = input;
  const repoEv = evidence.filter((e) => e.repository === repo.full_name);
  const notes: string[] = [];

  if (repo.archived) {
    notes.push('Repository is archived; integration carries high maintenance risk.');
  }

  const verifiedTechs = new Set(
    repoEv.filter((e) => e.status === 'verified').map((e) => e.technology.toLowerCase()),
  );
  const weakTechs = new Set(
    repoEv.filter((e) => e.status === 'weak').map((e) => e.technology.toLowerCase()),
  );

  const repoLangs = new Set(
    [repo.primary_language ?? '', ...Object.keys(repo.languages ?? {})]
      .map((l) => l.toLowerCase())
      .filter(Boolean),
  );

  const targetLangs = workspaceStack.filter((s) =>
    ['typescript', 'javascript/node.js', 'python', 'rust', 'go', 'java'].includes(
      s.toLowerCase(),
    ),
  );

  let languageDim: GitHubCompatibility['dimensions']['language'] = 'Insufficient evidence';
  if (repoLangs.size > 0) {
    if (targetLangs.length === 0) {
      languageDim = 'Compatible';
    } else {
      const overlap = targetLangs.some(
        (tl) =>
          repoLangs.has(tl.toLowerCase()) ||
          (tl.toLowerCase().includes('node') && repoLangs.has('javascript')) ||
          (tl.toLowerCase().includes('node') && repoLangs.has('typescript')),
      );
      languageDim = overlap ? 'Compatible' : 'Incompatible';
    }
  }

  let frameworkDim: GitHubCompatibility['dimensions']['framework'] = 'Insufficient evidence';
  if (requiredTechnologies.length > 0) {
    const verifiedCount = requiredTechnologies.filter((t) =>
      verifiedTechs.has(t.toLowerCase()),
    ).length;
    const weakCount = requiredTechnologies.filter((t) =>
      weakTechs.has(t.toLowerCase()),
    ).length;

    if (verifiedCount === requiredTechnologies.length) {
      frameworkDim = 'Compatible';
    } else if (verifiedCount > 0 || weakCount > 0) {
      frameworkDim = 'Partially compatible';
    } else {
      frameworkDim = 'Insufficient evidence';
    }
  }

  const hasManifest = repoEv.some(
    (e) => e.strength === 'dependency_manifest' || e.strength === 'lockfile_entry',
  );
  const hasLockfile = repoEv.some((e) => e.strength === 'lockfile_entry');

  const runtimeDim: GitHubCompatibility['dimensions']['runtime'] =
    languageDim === 'Incompatible'
      ? 'Incompatible'
      : hasManifest
        ? 'Compatible'
        : 'Insufficient evidence';

  const dependencyDim: GitHubCompatibility['dimensions']['dependency'] = hasManifest
    ? 'Compatible'
    : 'Insufficient evidence';

  const versionConstraintsDim: GitHubCompatibility['dimensions']['version_constraints'] =
    hasLockfile
      ? 'Compatible'
      : hasManifest
        ? 'Partially compatible'
        : 'Insufficient evidence';

  const architectureDim: GitHubCompatibility['dimensions']['architecture'] =
    repoEv.some((e) => e.strength === 'source_usage')
      ? 'Compatible'
      : 'Insufficient evidence';

  const integrationComplexity: GitHubCompatibility['dimensions']['integration_complexity'] =
    repo.archived
      ? 'High'
      : languageDim === 'Incompatible'
        ? 'High'
        : frameworkDim === 'Compatible' && hasLockfile
          ? 'Low'
          : hasManifest
            ? 'Medium'
            : 'Unknown';

  let overall: GitHubCompatibility['overall_status'] = 'Insufficient evidence';
  if (languageDim === 'Incompatible' || repo.archived) {
    overall = repo.archived ? 'Partially compatible' : 'Incompatible';
  } else if (frameworkDim === 'Compatible' && languageDim === 'Compatible') {
    overall = 'Compatible';
  } else if (
    frameworkDim === 'Partially compatible' ||
    languageDim === 'Compatible'
  ) {
    overall = 'Partially compatible';
  }

  if (overall === 'Insufficient evidence') {
    notes.push('Insufficient manifest or source evidence to confirm compatibility.');
  }

  return {
    schema_version: SCHEMA_VERSION,
    repository: repo.full_name,
    overall_status: overall,
    dimensions: {
      language: languageDim,
      framework: frameworkDim,
      runtime: runtimeDim,
      dependency: dependencyDim,
      architecture: architectureDim,
      integration_complexity: integrationComplexity,
      version_constraints: versionConstraintsDim,
    },
    notes,
  };
}
