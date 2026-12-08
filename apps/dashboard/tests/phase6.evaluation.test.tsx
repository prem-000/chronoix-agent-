import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { EvaluationReportView } from '../src/components/evaluation/EvaluationReportView';
import type { EvaluationReport } from '../src/types/contracts';

const MOCK_EVAL: EvaluationReport = {
  schema_version: '1.0.0',
  evaluation_id: 'eval_01JE6A1B2C3D4E5F6G7H8J9K0M',
  conversation_id: 'conv_1',
  run_id: 'run_1',
  dataset_version: '1.0.0',
  algorithm_version: '1.0.0',
  passed: false,
  summary_metrics: [
    { name: 'citation_precision', value: 0.92, unit: 'ratio' },
    { name: 'retrieval_recall_at_5', value: 0.88, unit: 'ratio' },
    { name: 'retrieval_latency_ms', value: 14, unit: 'ms' },
  ],
  results: [],
  findings: [
    {
      finding_id: 'f1',
      severity: 'warning',
      category: 'uncited_claim',
      message: 'One partially supported claim detected.',
    },
  ],
  baseline_comparison: null,
  duration_ms: 18,
  limitations: ['Deterministic verification only.'],
  created_at: '2026-12-03T17:45:00.000Z',
};

describe('Phase 6 — Inline EvaluationReportView', () => {
  it('renders evaluation metrics, expands findings, and shows limitations', () => {
    render(<EvaluationReportView report={MOCK_EVAL} />);

    expect(screen.getByTestId('evaluation-report-view')).toBeInTheDocument();
    expect(screen.getByText('Issues Detected')).toBeInTheDocument();
    expect(screen.getByText('92%')).toBeInTheDocument();
    expect(screen.getByText('88%')).toBeInTheDocument();

    fireEvent.click(screen.getByText('View Findings (1)'));
    expect(screen.getByTestId('evaluation-findings-list')).toHaveTextContent(
      'One partially supported claim detected.',
    );
    expect(screen.getByText(/Deterministic verification only/)).toBeInTheDocument();
  });
});
