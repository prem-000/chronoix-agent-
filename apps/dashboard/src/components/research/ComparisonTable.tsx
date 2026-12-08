'use client';

import React, { useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle } from '@/components/ui';
import type { GitHubComparison } from '@/types/contracts';

export interface ComparisonTableProps {
  comparison: GitHubComparison;
  onRerank?: (weights: Record<string, number>) => Promise<void>;
}

export function ComparisonTable({ comparison, onRerank }: ComparisonTableProps) {
  const [weights, setWeights] = useState(comparison.weights);
  const [busy, setBusy] = useState(false);

  const handleRerank = async () => {
    if (!onRerank) return;
    setBusy(true);
    try {
      await onRerank(weights);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card data-testid="comparison-table">
      <CardHeader>
        <CardTitle style={{ fontSize: 'var(--text-body)' }}>
          Repository Comparison (Scoring v{comparison.scoring_version})
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div style={{ overflowX: 'auto' }}>
          <table
            style={{
              width: '100%',
              borderCollapse: 'collapse',
              fontSize: 'var(--text-supporting)',
            }}
          >
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border-default)', textAlign: 'left' }}>
                <th style={{ padding: 'var(--space-2)' }}>Repository</th>
                <th style={{ padding: 'var(--space-2)' }}>Score</th>
                <th style={{ padding: 'var(--space-2)' }}>Rel</th>
                <th style={{ padding: 'var(--space-2)' }}>Impl</th>
                <th style={{ padding: 'var(--space-2)' }}>Fresh</th>
                <th style={{ padding: 'var(--space-2)' }}>Maint</th>
                <th style={{ padding: 'var(--space-2)' }}>Comp</th>
              </tr>
            </thead>
            <tbody>
              {comparison.entries.map((e) => (
                <tr
                  key={e.repository}
                  style={{ borderBottom: '1px solid var(--border-default)' }}
                >
                  <td style={{ padding: 'var(--space-2)', fontWeight: 500 }}>{e.repository}</td>
                  <td style={{ padding: 'var(--space-2)', fontWeight: 700 }}>{e.total_score}</td>
                  <td style={{ padding: 'var(--space-2)' }}>{e.breakdown.relevance}</td>
                  <td style={{ padding: 'var(--space-2)' }}>{e.breakdown.implementation}</td>
                  <td style={{ padding: 'var(--space-2)' }}>{e.breakdown.freshness}</td>
                  <td style={{ padding: 'var(--space-2)' }}>{e.breakdown.maintenance}</td>
                  <td style={{ padding: 'var(--space-2)' }}>{e.breakdown.completeness}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {onRerank && (
          <div
            style={{
              marginTop: 'var(--space-3)',
              paddingTop: 'var(--space-3)',
              borderTop: '1px solid var(--border-default)',
              display: 'flex',
              flexWrap: 'wrap',
              gap: 'var(--space-2)',
              alignItems: 'center',
            }}
          >
            {(
              ['relevance', 'implementation', 'freshness', 'maintenance', 'completeness'] as const
            ).map((key) => (
              <label
                key={key}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                  fontSize: 'var(--text-metadata)',
                }}
              >
                <span>{key}:</span>
                <input
                  type="number"
                  step="0.05"
                  min="0"
                  max="1"
                  aria-label={`Weight ${key}`}
                  value={weights[key]}
                  onChange={(e) =>
                    setWeights((prev) => ({
                      ...prev,
                      [key]: Number.parseFloat(e.target.value) || 0,
                    }))
                  }
                  style={{
                    width: '56px',
                    padding: '2px 4px',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border-default)',
                  }}
                />
              </label>
            ))}
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => void handleRerank()}>
              {busy ? 'Reranking...' : 'Rerank'}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
