import React from 'react';
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui';
import type {
  GitHubCompatibility,
  GitHubEvidence,
  GitHubRepository,
} from '@/types/contracts';
import { CompatibilityChips } from './CompatibilityChips';
import { EvidencePanel } from './EvidencePanel';
import { RepositoryFreshness } from './RepositoryFreshness';

export interface RepositoryCardProps {
  repository: GitHubRepository;
  evidence: GitHubEvidence[];
  compatibility?: GitHubCompatibility;
  score?: number;
}

export function RepositoryCard({
  repository,
  evidence,
  compatibility,
  score,
}: RepositoryCardProps) {
  return (
    <Card data-testid={`repo-card-${repository.full_name}`}>
      <CardHeader>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 'var(--space-2)',
          }}
        >
          <CardTitle style={{ fontSize: 'var(--text-body)' }}>
            <a
              href={repository.html_url}
              target="_blank"
              rel="noreferrer"
              style={{ color: 'var(--color-primary)', textDecoration: 'none' }}
            >
              {repository.full_name}
            </a>
          </CardTitle>
          {score !== undefined && <Badge variant="info">Score: {score}</Badge>}
        </div>
        {repository.description && (
          <CardDescription>{repository.description}</CardDescription>
        )}
      </CardHeader>
      <CardContent>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          <RepositoryFreshness
            freshness={repository.freshness}
            timestamps={repository.timestamps}
          />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-1)' }}>
            {repository.primary_language && (
              <Badge variant="neutral">{repository.primary_language}</Badge>
            )}
            {repository.license && <Badge variant="neutral">{repository.license}</Badge>}
            <Badge variant="neutral">Stars: {repository.stars}</Badge>
          </div>
          {compatibility && <CompatibilityChips compatibility={compatibility} />}
          <EvidencePanel evidence={evidence} />
        </div>
      </CardContent>
    </Card>
  );
}
