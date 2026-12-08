'use client';

import React, { useState } from 'react';
import { Badge, Card, CardContent, CardHeader, CardTitle } from '@/components/ui';
import type { GitHubResearchReport } from '@/types/contracts';
import { ComparisonTable } from './ComparisonTable';
import { RecommendationList } from './RecommendationList';
import { RepositoryCard } from './RepositoryCard';

export interface ResearchReportViewProps {
  report: GitHubResearchReport;
  onRerank?: (reportId: string, weights: Record<string, number>) => Promise<GitHubResearchReport>;
}

export function ResearchReportView({
  report: initialReport,
  onRerank,
}: ResearchReportViewProps) {
  const [report, setReport] = useState(initialReport);

  return (
    <div
      data-testid="research-report-view"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--space-3)',
        width: '100%',
      }}
    >
      <Card>
        <CardHeader>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <CardTitle style={{ fontSize: 'var(--text-body)' }}>
              GitHub Research Metadata
            </CardTitle>
            <Badge variant={report.incomplete_results ? 'warning' : 'success'}>
              {report.incomplete_results ? 'Incomplete results' : 'Complete'}
            </Badge>
          </div>
        </CardHeader>
        <CardContent>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
              gap: 'var(--space-2)',
              fontSize: 'var(--text-supporting)',
            }}
          >
            <div>
              Search performed: <strong>{report.searched_at}</strong> ({report.timezone})
            </div>
            <div>
              Discovered: <strong>{report.discovered_count}</strong>
            </div>
            <div>
              Inspected: <strong>{report.inspected_count}</strong>
            </div>
          </div>
          {report.incomplete_results && report.incomplete_reason && (
            <div
              role="alert"
              style={{
                marginTop: 'var(--space-2)',
                padding: 'var(--space-2)',
                borderRadius: 'var(--radius-sm)',
                backgroundColor: 'var(--color-warning-bg)',
                color: 'var(--color-warning)',
                fontSize: 'var(--text-metadata)',
              }}
            >
              {report.incomplete_reason}
            </div>
          )}
        </CardContent>
      </Card>

      {report.repositories.map((repo) => {
        const repoEvidence = report.evidence.filter((e) => e.repository === repo.full_name);
        const compat = report.compatibility.find((c) => c.repository === repo.full_name);
        const scoreEntry = report.comparison.entries.find(
          (e) => e.repository === repo.full_name,
        );
        return (
          <RepositoryCard
            key={repo.full_name}
            repository={repo}
            evidence={repoEvidence}
            {...(compat ? { compatibility: compat } : {})}
            {...(scoreEntry ? { score: scoreEntry.total_score } : {})}
          />
        );
      })}

      {report.comparison.entries.length > 0 && (
        <ComparisonTable
          comparison={report.comparison}
          onRerank={
            onRerank
              ? async (weights) => {
                  const updated = await onRerank(report.report_id, weights);
                  setReport(updated);
                }
              : undefined
          }
        />
      )}

      <RecommendationList recommendations={report.recommendations} />
    </div>
  );
}
