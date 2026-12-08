'use client';

import React, { useState } from 'react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui';
import type { EvaluationReport } from '@/types/contracts';

export interface EvaluationReportViewProps {
  report: EvaluationReport;
}

function formatMetricValue(value: number, unit: string): string {
  if (unit === 'ratio') return `${Math.round(value * 100)}%`;
  if (unit === 'ms') return `${value}ms`;
  if (unit === 'usd') return `$${value.toFixed(4)}`;
  return String(value);
}

export function EvaluationReportView({ report }: EvaluationReportViewProps) {
  const [expandedIssues, setExpandedIssues] = useState(false);

  return (
    <Card data-testid="evaluation-report-view">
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
            Engineering Answer Evaluation
          </CardTitle>
          <Badge variant={report.passed ? 'success' : 'error'}>
            {report.passed ? 'Passed' : 'Issues Detected'}
          </Badge>
        </div>
        <CardDescription>
          Run {report.evaluation_id} · Dataset v{report.dataset_version} · Algo v
          {report.algorithm_version} · {report.duration_ms}ms
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))',
              gap: 'var(--space-2)',
            }}
          >
            {report.summary_metrics.slice(0, 6).map((m) => (
              <div
                key={m.name}
                style={{
                  padding: 'var(--space-2)',
                  borderRadius: 'var(--radius-md)',
                  backgroundColor: 'var(--bg-secondary)',
                  border: '1px solid var(--border-default)',
                }}
              >
                <div style={{ fontSize: 'var(--text-section-title)', fontWeight: 700 }}>
                  {formatMetricValue(m.value, m.unit)}
                </div>
                <div style={{ fontSize: 'var(--text-metadata)', color: 'var(--text-secondary)' }}>
                  {m.name}
                </div>
              </div>
            ))}
          </div>

          {report.findings.length > 0 && (
            <div>
              <Button
                variant="secondary"
                size="sm"
                aria-expanded={expandedIssues}
                onClick={() => setExpandedIssues((v) => !v)}
              >
                {expandedIssues
                  ? 'Hide Issues'
                  : `View Findings (${report.findings.length})`}
              </Button>
              {expandedIssues && (
                <div
                  data-testid="evaluation-findings-list"
                  style={{
                    marginTop: 'var(--space-2)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 'var(--space-1)',
                  }}
                >
                  {report.findings.map((f) => (
                    <div
                      key={f.finding_id}
                      style={{
                        padding: 'var(--space-2)',
                        borderRadius: 'var(--radius-sm)',
                        backgroundColor: 'var(--bg-secondary)',
                        border: '1px solid var(--border-default)',
                        fontSize: 'var(--text-metadata)',
                      }}
                    >
                      <Badge variant={f.severity === 'critical' ? 'error' : 'warning'}>
                        {f.severity}
                      </Badge>{' '}
                      <strong>{f.category}</strong>: {f.message}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {report.limitations.length > 0 && (
            <div style={{ fontSize: 'var(--text-metadata)', color: 'var(--text-secondary)' }}>
              Limitations: {report.limitations.join(' ')}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
