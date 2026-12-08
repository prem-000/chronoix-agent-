import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ResearchReportView } from '../src/components/research/ResearchReportView';
import { GitHubSettings } from '../src/components/settings/GitHubSettings';
import type { GitHubResearchReport } from '../src/types/contracts';

const MOCK_REPORT: GitHubResearchReport = {
  schema_version: '1.0.0',
  report_id: 'rr_01JE6A1B2C3D4E5F6G7H8J9K0M',
  conversation_id: null,
  run_id: null,
  query: 'LangGraph TypeScript',
  searched_at: '2026-12-03T17:00:00.000Z',
  timezone: 'Asia/Kolkata',
  queries_executed: ['LangGraph TypeScript'],
  discovered_count: 2,
  inspected_count: 1,
  incomplete_results: true,
  incomplete_reason: 'Rate limit reached during second repo',
  repositories: [
    {
      schema_version: '1.0.0',
      full_name: 'acme/verified-agent',
      owner: 'acme',
      name: 'verified-agent',
      html_url: 'https://github.com/acme/verified-agent',
      description: 'Engineering agent',
      visibility: 'public',
      archived: false,
      default_branch: 'main',
      primary_language: 'TypeScript',
      languages: { TypeScript: 12000 },
      license: 'MIT',
      stars: 42,
      forks: 5,
      open_issues: 2,
      timestamps: {
        searchedAt: '2026-12-03T17:00:00.000Z',
        repositoryCreatedAt: { value: '2026-01-01T00:00:00Z', retrieved_at: '2026-12-03T17:00:00.000Z' },
        repositoryUpdatedAt: { value: '2026-12-01T00:00:00Z', retrieved_at: '2026-12-03T17:00:00.000Z' },
        repositoryPushedAt: { value: '2026-12-01T00:00:00Z', retrieved_at: '2026-12-03T17:00:00.000Z' },
        lastCommitAt: { value: '2026-12-02T12:00:00Z', retrieved_at: '2026-12-03T17:00:00.000Z' },
        retrievedAt: '2026-12-03T17:00:00.000Z',
      },
      freshness: {
        classification: 'Recently active',
        days_since_push: 1,
        reason: 'Latest code activity was 1 day(s) ago.',
      },
    },
  ],
  evidence: [
    {
      schema_version: '1.0.0',
      evidence_id: 'ev_1',
      repository: 'acme/verified-agent',
      technology: 'LangGraph',
      strength: 'source_usage',
      status: 'verified',
      source_url: 'https://github.com/acme/verified-agent/blob/main/src/index.ts',
      file_path: 'src/index.ts',
      line_range: '1-1',
      retrieved_at: '2026-12-03T17:00:00.000Z',
      claim: 'LangGraph imported in src/index.ts',
    },
  ],
  compatibility: [
    {
      schema_version: '1.0.0',
      repository: 'acme/verified-agent',
      overall_status: 'Compatible',
      dimensions: {
        language: 'Compatible',
        framework: 'Compatible',
        runtime: 'Compatible',
        dependency: 'Compatible',
        architecture: 'Compatible',
        integration_complexity: 'Low',
        version_constraints: 'Compatible',
      },
      notes: [],
    },
  ],
  comparison: {
    schema_version: '1.0.0',
    scoring_version: '1.0.0',
    weights: {
      relevance: 0.35,
      implementation: 0.25,
      freshness: 0.2,
      maintenance: 0.1,
      completeness: 0.1,
    },
    entries: [
      {
        repository: 'acme/verified-agent',
        total_score: 92,
        breakdown: {
          relevance: 100,
          implementation: 100,
          freshness: 100,
          maintenance: 75,
          completeness: 100,
        },
      },
    ],
  },
  recommendations: [
    {
      repository: 'acme/verified-agent',
      rationale: 'Score 92/100',
      caveats: ['Search returned partial results.'],
    },
  ],
  uncertainties: [],
};

describe('Phase 4 — D3 Research & D4 Comparison + GitHub Settings', () => {
  it('renders ResearchReportView, expands EvidencePanel, and triggers Rerank', async () => {
    const onRerank = vi.fn(async () => MOCK_REPORT);
    render(<ResearchReportView report={MOCK_REPORT} onRerank={onRerank} />);

    expect(screen.getByText('Incomplete results')).toBeInTheDocument();
    expect(screen.getByTestId('repo-card-acme/verified-agent')).toBeInTheDocument();
    expect(screen.getByTestId('comparison-table')).toBeInTheDocument();
    expect(screen.getByTestId('recommendation-list')).toBeInTheDocument();

    fireEvent.click(screen.getByText(/Evidence \(1 verified/));
    expect(screen.getByTestId('evidence-panel-list')).toHaveTextContent('src/index.ts:1-1');

    fireEvent.click(screen.getByText('Rerank'));
    expect(onRerank).toHaveBeenCalledTimes(1);
  });

  it('renders GitHubSettings connect and disconnect states', async () => {
    const onConnect = vi.fn(async () => {});
    const onDisconnect = vi.fn(async () => {});

    const { rerender } = render(
      <GitHubSettings
        connected={false}
        tokenHint={null}
        authorizedPrivateRepos={[]}
        rateLimitRemaining={58}
        rateLimitMax={60}
        onConnect={onConnect}
        onDisconnect={onDisconnect}
      />,
    );

    expect(screen.getByText('Public mode (no token)')).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('github_pat_...'), {
      target: { value: 'github_pat_12345678' },
    });
    fireEvent.click(screen.getByText('Connect GitHub'));
    expect(onConnect).toHaveBeenCalledWith('github_pat_12345678', []);

    rerender(
      <GitHubSettings
        connected={true}
        tokenHint="gith...5678"
        authorizedPrivateRepos={['org/repo']}
        rateLimitRemaining={4999}
        rateLimitMax={5000}
        onConnect={onConnect}
        onDisconnect={onDisconnect}
      />,
    );
    expect(screen.getByText('Connected (gith...5678)')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Disconnect GitHub'));
    expect(onDisconnect).toHaveBeenCalledTimes(1);
  });
});
