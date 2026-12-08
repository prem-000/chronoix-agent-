import type {
  GitHubComparison,
  GitHubEvidence,
  GitHubRepository,
} from '../../types/contracts.js';
import { SCHEMA_VERSION } from '../../utils/runtime.js';

export type RankingWeights = GitHubComparison['weights'];

export const DEFAULT_RANKING_WEIGHTS: RankingWeights = {
  relevance: 0.35,
  implementation: 0.25,
  freshness: 0.20,
  maintenance: 0.10,
  completeness: 0.10,
};

export const SCORING_VERSION = '1.0.0';

function normalizeWeights(w: Partial<RankingWeights> = {}): RankingWeights {
  const merged: RankingWeights = {
    relevance: w.relevance ?? DEFAULT_RANKING_WEIGHTS.relevance,
    implementation: w.implementation ?? DEFAULT_RANKING_WEIGHTS.implementation,
    freshness: w.freshness ?? DEFAULT_RANKING_WEIGHTS.freshness,
    maintenance: w.maintenance ?? DEFAULT_RANKING_WEIGHTS.maintenance,
    completeness: w.completeness ?? DEFAULT_RANKING_WEIGHTS.completeness,
  };
  const sum =
    merged.relevance +
    merged.implementation +
    merged.freshness +
    merged.maintenance +
    merged.completeness;
  if (sum <= 0) return { ...DEFAULT_RANKING_WEIGHTS };
  return {
    relevance: Number((merged.relevance / sum).toFixed(4)),
    implementation: Number((merged.implementation / sum).toFixed(4)),
    freshness: Number((merged.freshness / sum).toFixed(4)),
    maintenance: Number((merged.maintenance / sum).toFixed(4)),
    completeness: Number((merged.completeness / sum).toFixed(4)),
  };
}

function scoreRelevance(repo: GitHubRepository, technologies: string[]): number {
  if (technologies.length === 0) return 25;
  const hay = [
    repo.full_name,
    repo.description ?? '',
    repo.primary_language ?? '',
    ...(repo.topics ?? []),
    ...Object.keys(repo.languages ?? {}),
  ]
    .join(' ')
    .toLowerCase();

  let matched = 0;
  for (const t of technologies) {
    if (hay.includes(t.toLowerCase())) matched++;
  }
  return Math.round((matched / technologies.length) * 100);
}

function scoreImplementation(
  repoEvidence: GitHubEvidence[],
  technologies: string[],
): number {
  if (technologies.length === 0) return 0;
  let points = 0;
  for (const tech of technologies) {
    const items = repoEvidence.filter(
      (e) => e.technology.toLowerCase() === tech.toLowerCase(),
    );
    if (items.some((e) => e.status === 'verified')) {
      points += 100;
    } else if (items.some((e) => e.status === 'weak')) {
      points += 35; // README mention only
    }
  }
  return Math.round(points / technologies.length);
}

function scoreFreshness(repo: GitHubRepository): number {
  switch (repo.freshness.classification) {
    case 'Recently active':
      return 100;
    case 'Active':
      return 70;
    case 'Stale':
      return 25;
    case 'Archived':
      return 0;
    default:
      return 15;
  }
}

function scoreMaintenance(repo: GitHubRepository): number {
  if (repo.archived) return 0;
  let score = 30;
  if (repo.license) score += 30;
  if (repo.description) score += 15;
  // Cap star/fork contribution so popularity never dominates quality
  if (repo.stars > 10) score += 15;
  if (repo.forks > 2) score += 10;
  return Math.min(100, score);
}

function scoreCompleteness(repo: GitHubRepository, repoEvidence: GitHubEvidence[]): number {
  let score = 0;
  if ('value' in repo.timestamps.repositoryPushedAt) score += 25;
  if ('value' in repo.timestamps.lastCommitAt) score += 25;
  if (Object.keys(repo.languages ?? {}).length > 0) score += 20;
  if (repoEvidence.some((e) => e.status === 'verified')) score += 30;
  return Math.min(100, score);
}

export function rankRepositories(input: {
  repositories: GitHubRepository[];
  evidence: GitHubEvidence[];
  technologies: string[];
  weights?: Partial<RankingWeights>;
}): GitHubComparison {
  const weights = normalizeWeights(input.weights);

  const entries = input.repositories.map((repo) => {
    const repoEvidence = input.evidence.filter((e) => e.repository === repo.full_name);
    const R = scoreRelevance(repo, input.technologies);
    const I = scoreImplementation(repoEvidence, input.technologies);
    const F = scoreFreshness(repo);
    const M = scoreMaintenance(repo);
    const C = scoreCompleteness(repo, repoEvidence);

    const total = Number(
      (
        weights.relevance * R +
        weights.implementation * I +
        weights.freshness * F +
        weights.maintenance * M +
        weights.completeness * C
      ).toFixed(2),
    );

    return {
      repository: repo.full_name,
      total_score: total,
      breakdown: {
        relevance: R,
        implementation: I,
        freshness: F,
        maintenance: M,
        completeness: C,
      },
    };
  });

  entries.sort(
    (a, b) => b.total_score - a.total_score || a.repository.localeCompare(b.repository),
  );

  return {
    schema_version: SCHEMA_VERSION,
    scoring_version: SCORING_VERSION,
    weights,
    entries,
  };
}
