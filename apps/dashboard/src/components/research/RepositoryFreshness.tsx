import React from 'react';
import { Badge, type BadgeVariant } from '@/components/ui';
import type { GitHubRepository } from '@/types/contracts';

export interface RepositoryFreshnessProps {
  freshness: GitHubRepository['freshness'];
  timestamps: GitHubRepository['timestamps'];
}

function freshnessVariant(
  classification: GitHubRepository['freshness']['classification'],
): BadgeVariant {
  switch (classification) {
    case 'Recently active':
      return 'success';
    case 'Active':
      return 'info';
    case 'Stale':
      return 'warning';
    case 'Archived':
      return 'error';
    default:
      return 'neutral';
  }
}

export function RepositoryFreshness({
  freshness,
  timestamps,
}: RepositoryFreshnessProps) {
  const pushedText =
    'value' in timestamps.repositoryPushedAt
      ? timestamps.repositoryPushedAt.value
      : timestamps.repositoryPushedAt.reason;

  const commitText =
    'value' in timestamps.lastCommitAt
      ? timestamps.lastCommitAt.value
      : timestamps.lastCommitAt.reason;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
        <Badge variant={freshnessVariant(freshness.classification)}>
          {freshness.classification}
        </Badge>
        <span style={{ fontSize: 'var(--text-metadata)', color: 'var(--text-secondary)' }}>
          {freshness.reason}
        </span>
      </div>
      <div style={{ fontSize: 'var(--text-metadata)', color: 'var(--text-secondary)' }}>
        Pushed: {pushedText} | Last commit: {commitText}
      </div>
    </div>
  );
}
