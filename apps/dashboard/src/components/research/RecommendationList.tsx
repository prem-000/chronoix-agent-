import React from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui';
import type { GitHubResearchReport } from '@/types/contracts';

export interface RecommendationListProps {
  recommendations: GitHubResearchReport['recommendations'];
}

export function RecommendationList({ recommendations }: RecommendationListProps) {
  if (recommendations.length === 0) return null;

  return (
    <Card data-testid="recommendation-list">
      <CardHeader>
        <CardTitle style={{ fontSize: 'var(--text-body)' }}>Recommendations</CardTitle>
      </CardHeader>
      <CardContent>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          {recommendations.map((rec) => (
            <div
              key={rec.repository}
              style={{
                padding: 'var(--space-2)',
                borderRadius: 'var(--radius-md)',
                backgroundColor: 'var(--bg-secondary)',
                border: '1px solid var(--border-default)',
                fontSize: 'var(--text-supporting)',
              }}
            >
              <div>
                <strong>{rec.repository}</strong> — {rec.rationale}
              </div>
              {rec.caveats.length > 0 && (
                <ul style={{ margin: '4px 0 0', paddingLeft: '18px', color: 'var(--color-warning)' }}>
                  {rec.caveats.map((c, idx) => (
                    <li key={idx}>{c}</li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
