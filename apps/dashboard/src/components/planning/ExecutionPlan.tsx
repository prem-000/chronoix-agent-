'use client';

import React, { useState } from 'react';
import { Badge, type BadgeVariant } from '@/components/ui';
import type { Plan, PlanStep } from '@/types/contracts';

export interface AgentObservabilityRecord {
  agent_id: string;
  run_id: string;
  task_id: string;
  status: string;
  tool_calls: Array<{
    tool_name: string;
    output_summary: string;
    duration_ms: number;
    error?: string;
  }>;
  findings: string[];
  evidence_refs: string[];
}

export interface ExecutionEvidenceRecord {
  execution_id: string;
  command: string;
  status: string;
  exit_code: number | null;
  duration_ms: number;
  installed_dependencies?: Record<string, string>;
  cleanup_verified?: boolean;
}

export interface ModelInvocationEvidence {
  agent_id: string;
  execution_id: string;
  provider: string;
  model: string;
  status: string;
  duration_ms: number;
  error?: string;
}

export interface CodingSummaryEvidence {
  repository?: string;
  coding_mode?: string;
  llm_provider?: string;
  llm_model?: string;
  llm_generation_status?: string;
  files_inspected?: string[];
  modified_files?: string[];
  generated_patch?: string;
  diff_summary?: string;
  generated_patch_history?: Array<{
    attempt: number;
    execution_id: string;
    diff: string;
    model_response: string;
    applied: boolean;
    validation_error?: string;
  }>;
  repair_attempts?: Array<{
    attempt: number;
    failure_stage: string;
    error_summary: string;
    patch_applied: boolean;
    succeeded: boolean;
  }>;
  baseline_test_result?: { exit_code: number | null; summary: string };
  final_test_result?: { exit_code: number | null; summary: string };
  regression_test_result?: { exit_code: number | null; summary: string };
  quality_result?: { exit_code: number | null; summary: string };
  cli_verification?: { executed: boolean; exit_code: number | null; output: string };
  cleanup_verified?: boolean;
  workspace_integrity?: boolean;
  completion_decision?: string;
  completion_reasons?: string[];
}

export interface ExecutionPlanProps {
  plan: Plan;
  agentRecords?: AgentObservabilityRecord[];
  executionRecords?: ExecutionEvidenceRecord[];
  modelInvocations?: ModelInvocationEvidence[];
  codingSummary?: CodingSummaryEvidence | null;
  hideHeading?: boolean;
}

function statusVariant(status: PlanStep['status'] | Plan['status']): BadgeVariant {
  switch (status) {
    case 'completed':
      return 'success';
    case 'in_progress':
    case 'active':
      return 'info';
    case 'failed':
    case 'cancelled':
    case 'blocked':
      return 'error';
    case 'not_verified':
    case 'not_executed':
      return 'warning';
    default:
      return 'neutral';
  }
}

function statusIcon(status: PlanStep['status']): string {
  switch (status) {
    case 'completed':
      return '✓';
    case 'in_progress':
      return '•';
    case 'failed':
    case 'blocked':
      return '!';
    case 'not_verified':
      return '?';
    case 'skipped':
      return '–';
    default:
      return '○';
  }
}

function formatDuration(start?: string, end?: string): string | null {
  if (!start || !end) return null;
  const ms = new Date(end).getTime() - new Date(start).getTime();
  if (!Number.isFinite(ms) || ms < 0) return null;
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

export function ExecutionPlan({
  plan,
  agentRecords = [],
  executionRecords = [],
  modelInvocations = [],
  codingSummary = null,
  hideHeading = false,
}: ExecutionPlanProps) {
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});

  return (
    <section data-testid="execution-plan" aria-labelledby="execution-plan-title">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        {!hideHeading && (
          <h2
            id="execution-plan-title"
            style={{ margin: 0, fontSize: 15, fontWeight: 680, letterSpacing: '-0.015em' }}
          >
            Execution plan
          </h2>
        )}
        <Badge variant={statusVariant(plan.status)} style={hideHeading ? { marginLeft: 'auto' } : undefined}>
          {plan.status}
        </Badge>
      </div>
      <p style={{ margin: '6px 0 6px', color: 'var(--text-muted)', fontSize: 12, lineHeight: 1.45 }}>
        {plan.goal}
      </p>
      <div style={{ marginBottom: 10, fontSize: 11, color: 'var(--text-muted)' }}>
        Task ID: <code>{plan.task_id}</code> · Plan ID: <code>{plan.plan_id}</code>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column' }}>
        {plan.steps.map((step) => {
          const expanded = Boolean(expandedSteps[step.step_id]);
          const duration = formatDuration(step.started_at, step.completed_at);
          const records = agentRecords.filter((r) =>
            step.agent === 'workspace'
              ? r.agent_id.includes('workspace')
              : step.agent === 'research'
                ? r.agent_id.includes('research')
                : false,
          );

          return (
            <div
              key={step.step_id}
              style={{ borderTop: '1px solid var(--border-subtle)' }}
            >
              <button
                type="button"
                aria-expanded={expanded}
                aria-label={`${expanded ? 'Hide' : 'Show'} diagnostics for ${step.title}`}
                onClick={() =>
                  setExpandedSteps((previous) => ({
                    ...previous,
                    [step.step_id]: !previous[step.step_id],
                  }))
                }
                className="chronix-focusable"
                style={{
                  width: '100%',
                  display: 'grid',
                  gridTemplateColumns: '22px minmax(0, 1fr) auto 12px',
                  alignItems: 'center',
                  gap: 8,
                  padding: '11px 0',
                  background: 'transparent',
                  border: 0,
                  color: 'var(--text-primary)',
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    display: 'grid',
                    width: 18,
                    height: 18,
                    placeItems: 'center',
                    borderRadius: '50%',
                    background: step.status === 'completed' ? '#e5f6ec' : 'var(--color-brand-soft)',
                    color: step.status === 'completed' ? '#27824f' : 'var(--color-brand)',
                    fontSize: 12,
                    fontWeight: 700,
                  }}
                >
                  {statusIcon(step.status)}
                </span>
                <span style={{ minWidth: 0 }}>
                  <span
                    style={{
                      display: 'block',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      fontSize: 13,
                      fontWeight: 580,
                    }}
                  >
                    {step.index + 1}. {step.title}
                  </span>
                </span>
                <Badge variant={statusVariant(step.status)} style={{ fontSize: 11, padding: '1px 6px' }}>
                  {step.status.replace('_', ' ')}
                </Badge>
                <span aria-hidden="true" style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                  {expanded ? '⌃' : '⌄'}
                </span>
              </button>

              {expanded && (
                <div
                  data-testid={`step-details-${step.step_id}`}
                  style={{
                    margin: '0 0 12px 30px',
                    padding: '10px 11px',
                    borderRadius: 7,
                    background: 'var(--bg-canvas)',
                    color: 'var(--text-muted)',
                    fontSize: 11,
                    lineHeight: 1.55,
                  }}
                >
                  <div><strong style={{ color: 'var(--text-primary)' }}>Status:</strong> {step.status}</div>
                  <div><strong style={{ color: 'var(--text-primary)' }}>Assigned agent:</strong> {step.agent}</div>
                  {duration && <div><strong style={{ color: 'var(--text-primary)' }}>Duration:</strong> {duration}</div>}
                  {step.description && <div><strong style={{ color: 'var(--text-primary)' }}>Details:</strong> {step.description}</div>}
                  {step.evidence_refs && step.evidence_refs.length > 0 && (
                    <div><strong style={{ color: 'var(--text-primary)' }}>Evidence:</strong> {step.evidence_refs.join(', ')}</div>
                  )}
                  {step.error && <div style={{ color: 'var(--color-error)' }}>Error: {step.error}</div>}
                  {records.map((record, index) => (
                    <div key={`${record.task_id}-${index}`} style={{ marginTop: 6 }}>
                      <strong style={{ color: 'var(--text-primary)' }}>{record.agent_id}</strong> ({record.status})
                      {record.tool_calls.length > 0 && (
                        <div>Tools: {record.tool_calls.map((tool) => `${tool.tool_name} (${tool.duration_ms}ms)`).join(', ')}</div>
                      )}
                      {record.findings.length > 0 && <div>{record.findings.slice(0, 2).join(' | ')}</div>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {modelInvocations.length > 0 && (
        <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--border-subtle)', fontSize: 11 }}>
          <strong style={{ color: 'var(--text-primary)' }}>Model Invocations</strong>
          {modelInvocations.map((inv) => (
            <div key={inv.execution_id} style={{ color: 'var(--text-muted)', marginTop: 4 }}>
              <code>{inv.execution_id}</code> · {inv.agent_id} → {inv.provider}/{inv.model} [{inv.status}] ({inv.duration_ms}ms)
              {inv.error ? <span style={{ color: 'var(--color-error)' }}> — {inv.error}</span> : null}
            </div>
          ))}
        </div>
      )}
      {codingSummary && (
        <div
          data-testid="coding-summary"
          style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--border-subtle)', fontSize: 11, color: 'var(--text-muted)' }}
        >
          <strong style={{ color: 'var(--text-primary)' }}>Autonomous Coding Evidence</strong>
          <div>
            Repository: <code>{codingSummary.repository ?? 'unknown'}</code> · Mode:{' '}
            <code>{codingSummary.coding_mode ?? 'unknown'}</code> · Model:{' '}
            <code>{codingSummary.llm_provider ?? 'none'}/{codingSummary.llm_model ?? 'none'}</code>{' '}
            <span>Generation: <code>{codingSummary.llm_generation_status ?? 'not recorded'}</code></span>
          </div>
          {codingSummary.files_inspected && codingSummary.files_inspected.length > 0 && (
            <div>Files inspected: {codingSummary.files_inspected.join(', ')}</div>
          )}
          {codingSummary.modified_files && codingSummary.modified_files.length > 0 && (
            <div>Files modified: {codingSummary.modified_files.join(', ')}</div>
          )}
          {codingSummary.repair_attempts && codingSummary.repair_attempts.length > 0 && (
            <div>
              Repair attempts ({codingSummary.repair_attempts.length}):{' '}
              {codingSummary.repair_attempts
                .map((r) => `#${r.attempt}[${r.failure_stage}:${r.succeeded ? 'ok' : 'fail'}]`)
                .join(', ')}
            </div>
          )}
          {codingSummary.baseline_test_result && (
            <div>
              Baseline tests: exit={codingSummary.baseline_test_result.exit_code ?? 'null'} —{' '}
              {codingSummary.baseline_test_result.summary}
            </div>
          )}
          {codingSummary.final_test_result && (
            <div>
              Final tests: exit={codingSummary.final_test_result.exit_code ?? 'null'} —{' '}
              {codingSummary.final_test_result.summary}
            </div>
          )}
          {codingSummary.regression_test_result && (
            <div>
              Regression tests: exit={codingSummary.regression_test_result.exit_code ?? 'null'} —{' '}
              {codingSummary.regression_test_result.summary}
            </div>
          )}
          {codingSummary.quality_result && (
            <div>
              Quality/build check: exit={codingSummary.quality_result.exit_code ?? 'null'} —{' '}
              {codingSummary.quality_result.summary}
            </div>
          )}
          {codingSummary.cli_verification && (
            <div>
              CLI verification: executed={codingSummary.cli_verification.executed ? 'yes' : 'no'}, exit=
              {codingSummary.cli_verification.exit_code ?? 'null'}
            </div>
          )}
          <div>
            Cleanup verified: {codingSummary.cleanup_verified ? 'yes' : 'no'} · Workspace integrity:{' '}
            {codingSummary.workspace_integrity ? 'yes' : 'no'}
          </div>
          {codingSummary.completion_decision && (
            <div>
              Independent completion decision:{' '}
              <strong style={{ color: 'var(--text-primary)' }}>{codingSummary.completion_decision}</strong>
              {codingSummary.completion_reasons && codingSummary.completion_reasons.length > 0
                ? ` — ${codingSummary.completion_reasons.join('; ')}`
                : ''}
            </div>
          )}
          {codingSummary.diff_summary && (
            <pre
              style={{
                marginTop: 6,
                padding: 8,
                borderRadius: 6,
                background: 'var(--bg-canvas)',
                overflowX: 'auto',
                maxHeight: 160,
                fontSize: 10,
              }}
            >
              {codingSummary.diff_summary}
            </pre>
          )}
        </div>
      )}
      {executionRecords.length > 0 && (
        <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--border-subtle)', fontSize: 11 }}>
          <strong style={{ color: 'var(--text-primary)' }}>Command Execution Evidence</strong>
          {executionRecords.map((ex) => (
            <div key={ex.execution_id} style={{ color: 'var(--text-muted)', marginTop: 4 }}>
              <code>{ex.execution_id}</code> · <code>{ex.command}</code> → {ex.status} (exit={ex.exit_code ?? 'null'}, {ex.duration_ms}ms)
              {ex.installed_dependencies && Object.keys(ex.installed_dependencies).length > 0 && (
                <div>Deps: {Object.entries(ex.installed_dependencies).map(([k, v]) => `${k}@${v}`).join(', ')}</div>
              )}
              {typeof ex.cleanup_verified === 'boolean' && (
                <div>Cleanup verified: {ex.cleanup_verified ? 'yes' : 'no'}</div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
