import type { GitHubRawRepo } from '../../github/client/githubClient.js';
import type { GitHubRepository } from '../../types/contracts.js';

export interface FreshnessConfig {
  recentlyActiveDays: number;
  activeDays: number;
}

export const DEFAULT_FRESHNESS_CONFIG: FreshnessConfig = {
  recentlyActiveDays: 30,
  activeDays: 180,
};

function toRetrievableTimestamp(
  raw: string | null | undefined,
  retrievedAt: string,
  sourceUrl: string,
  missingReason: string,
) {
  if (!raw || Number.isNaN(Date.parse(raw))) {
    return {
      status: 'unavailable' as const,
      reason: missingReason,
      attempted_at: retrievedAt,
    };
  }
  return {
    value: new Date(raw).toISOString(),
    retrieved_at: retrievedAt,
    source_url: sourceUrl,
  };
}

export function classifyFreshness(
  input: {
    archived: boolean;
    pushedAt: string | null | undefined;
    lastCommitAt: string | null | undefined;
    referenceTimeMs: number;
  },
  config: FreshnessConfig = DEFAULT_FRESHNESS_CONFIG,
): GitHubRepository['freshness'] {
  if (input.archived) {
    return {
      classification: 'Archived',
      days_since_push:
        input.pushedAt && !Number.isNaN(Date.parse(input.pushedAt))
          ? Math.max(
              0,
              Math.floor((input.referenceTimeMs - Date.parse(input.pushedAt)) / 86_400_000),
            )
          : null,
      reason: 'Repository is marked as archived on GitHub.',
    };
  }

  // Prefer lastCommitAt or pushedAt; never rely on updated_at for code activity
  const codeTs =
    input.lastCommitAt && !Number.isNaN(Date.parse(input.lastCommitAt))
      ? input.lastCommitAt
      : input.pushedAt && !Number.isNaN(Date.parse(input.pushedAt))
        ? input.pushedAt
        : null;

  if (!codeTs) {
    return {
      classification: 'Unknown',
      days_since_push: null,
      reason: 'Insufficient push or commit timestamp evidence.',
    };
  }

  const days = Math.max(
    0,
    Math.floor((input.referenceTimeMs - Date.parse(codeTs)) / 86_400_000),
  );

  if (days <= config.recentlyActiveDays) {
    return {
      classification: 'Recently active',
      days_since_push: days,
      reason: `Latest code activity was ${days} day(s) ago (within ${config.recentlyActiveDays}d window).`,
    };
  }
  if (days <= config.activeDays) {
    return {
      classification: 'Active',
      days_since_push: days,
      reason: `Latest code activity was ${days} day(s) ago (within ${config.activeDays}d window).`,
    };
  }

  return {
    classification: 'Stale',
    days_since_push: days,
    reason: `No code push activity in ${days} day(s) (exceeds ${config.activeDays}d window).`,
  };
}

export function buildRepositoryRecord(input: {
  raw: GitHubRawRepo;
  languages: Record<string, number>;
  lastCommitAt: string | null;
  searchedAt: string;
  retrievedAt: string;
  config?: FreshnessConfig;
}): GitHubRepository {
  const { raw, languages, lastCommitAt, searchedAt, retrievedAt, config } = input;
  const freshness = classifyFreshness(
    {
      archived: raw.archived,
      pushedAt: raw.pushed_at,
      lastCommitAt,
      referenceTimeMs: Date.parse(retrievedAt),
    },
    config,
  );

  return {
    schema_version: '1.0.0',
    full_name: raw.full_name,
    owner: raw.owner.login,
    name: raw.name,
    html_url: raw.html_url,
    description: raw.description,
    visibility: raw.private ? 'private' : 'public',
    archived: raw.archived,
    default_branch: raw.default_branch,
    primary_language: raw.language,
    languages,
    license: raw.license?.spdx_id ?? raw.license?.name ?? null,
    stars: raw.stargazers_count,
    forks: raw.forks_count,
    open_issues: raw.open_issues_count,
    topics: raw.topics ?? [],
    timestamps: {
      searchedAt,
      repositoryCreatedAt: toRetrievableTimestamp(
        raw.created_at,
        retrievedAt,
        raw.html_url,
        'Repository creation timestamp unavailable',
      ),
      repositoryUpdatedAt: toRetrievableTimestamp(
        raw.updated_at,
        retrievedAt,
        raw.html_url,
        'Repository updated_at timestamp unavailable',
      ),
      repositoryPushedAt: toRetrievableTimestamp(
        raw.pushed_at,
        retrievedAt,
        raw.html_url,
        'Repository pushed_at timestamp unavailable',
      ),
      lastCommitAt: toRetrievableTimestamp(
        lastCommitAt,
        retrievedAt,
        `${raw.html_url}/commits`,
        'Latest commit timestamp not retrieved',
      ),
      retrievedAt,
    },
    freshness,
  };
}
