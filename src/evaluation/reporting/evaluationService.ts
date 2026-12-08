import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { ContractValidator } from '../../contracts/validator.js';
import type { ConversationService } from '../../conversations/conversationService.js';
import type { DurableEventStore } from '../../events/eventStore.js';
import type { ReadOnlyFsGateway } from '../../fs/readOnlyFsGateway.js';
import type { WorkspaceIndexer } from '../../intelligence/workspaceIndexer.js';
import type { ResearchService } from '../../research/researchService.js';
import type {
  EvaluationBaseline,
  EvaluationCaseResult,
  EvaluationFinding,
  EvaluationMetric,
  EvaluationReport,
  OrchestrationRun,
  Plan,
} from '../../types/contracts.js';
import {
  SCHEMA_VERSION,
  createId,
  nowRuntimeTimestamp,
} from '../../utils/runtime.js';
import type { WorkspaceService } from '../../workspace/workspaceService.js';
import { loadEvaluationBaseline, loadEvaluationDataset } from '../datasets/datasetLoader.js';
import { evaluateAgentExecution } from '../evaluators/agentEvaluator.js';
import { evaluateGitHubReport } from '../evaluators/githubEvaluator.js';
import { detectHallucinations } from '../evaluators/hallucinationDetector.js';
import { evaluateRetrieval } from '../evaluators/retrievalEvaluator.js';
import { evaluateSecurityGates } from '../evaluators/securityEvaluator.js';
import { computeCostMetrics } from '../metrics/costMetrics.js';
import { compareAgainstBaseline } from '../regression/baselineComparator.js';

export const EVALUATION_ALGORITHM_VERSION = '1.0.0';

export class EvaluationService {
  private readonly db: Database.Database;
  private readonly validator: ContractValidator;
  private readonly conversations: ConversationService;
  private readonly workspaces: WorkspaceService;
  private readonly fsGateway: ReadOnlyFsGateway;
  private readonly indexer: WorkspaceIndexer;
  private readonly research: ResearchService;
  private readonly eventStore: DurableEventStore | undefined;
  private readonly timezone: string;

  constructor(deps: {
    db: Database.Database;
    validator: ContractValidator;
    conversations: ConversationService;
    workspaces: WorkspaceService;
    fsGateway: ReadOnlyFsGateway;
    indexer: WorkspaceIndexer;
    research: ResearchService;
    eventStore?: DurableEventStore;
    timezone?: string;
  }) {
    this.db = deps.db;
    this.validator = deps.validator;
    this.conversations = deps.conversations;
    this.workspaces = deps.workspaces;
    this.fsGateway = deps.fsGateway;
    this.indexer = deps.indexer;
    this.research = deps.research;
    this.eventStore = deps.eventStore;
    this.timezone = deps.timezone || 'UTC';
  }

  private emit(
    conversationId: string | null | undefined,
    runId: string | null | undefined,
    eventType: import('../../types/contracts.js').StreamEvent['event_type'],
    payload: Record<string, unknown>,
  ): void {
    if (!this.eventStore || !conversationId || !runId) return;
    this.eventStore.publish({
      event_type: eventType,
      conversation_id: conversationId,
      run_id: runId,
      payload,
    });
  }

  evaluateConversation(input: {
    conversationId: string;
    runId?: string | null;
    workspaceId?: string | null;
    baseline?: EvaluationBaseline | null;
  }): EvaluationReport {
    const startMs = Date.now();
    const evaluationId = createId('eval');
    const ts = nowRuntimeTimestamp(this.timezone).utc;

    this.emit(input.conversationId, input.runId, 'evaluation.started', {
      evaluation_id: evaluationId,
    });

    const { conversation, messages } = this.conversations.getWithMessages(
      input.conversationId,
    );
    const effectiveWsId = input.workspaceId ?? conversation.workspace_id;

    const runRows = this.db
      .prepare('SELECT * FROM runs WHERE conversation_id = ? ORDER BY created_at ASC')
      .all(input.conversationId) as Array<{
      run_id: string;
      conversation_id: string;
      workspace_id: string | null;
      plan_id: string | null;
      status: string;
      user_request: string;
      error: string | null;
      state_json: string;
      created_at: string;
      updated_at: string;
      completed_at: string | null;
    }>;

    const runs: OrchestrationRun[] = runRows.map((r) => ({
      schema_version: SCHEMA_VERSION,
      run_id: r.run_id,
      conversation_id: r.conversation_id,
      workspace_id: r.workspace_id,
      plan_id: r.plan_id,
      status: r.status as OrchestrationRun['status'],
      user_request: r.user_request,
      error: r.error,
      state: JSON.parse(r.state_json) as Record<string, unknown>,
      created_at: r.created_at,
      updated_at: r.updated_at,
      completed_at: r.completed_at,
    }));

    const planRows = this.db
      .prepare('SELECT plan_json FROM plans WHERE conversation_id = ?')
      .all(input.conversationId) as Array<{ plan_json: string }>;
    const plans = planRows.map((p) => JSON.parse(p.plan_json) as Plan);

    const allMetrics: EvaluationMetric[] = [];
    const allFindings: EvaluationFinding[] = [];
    const results: EvaluationCaseResult[] = [];

    // 1. Evaluate assistant responses for evidence grounding & hallucinations
    const assistantMessages = messages.filter((m) => m.role === 'assistant');
    let fsCtx: { workspaceId: string; canonicalRoot: string; traceId: string; actor: { type: 'system'; id: string } } | undefined;
    let expectedTreeHash: string | undefined;

    if (effectiveWsId) {
      try {
        const ws = this.workspaces.requireAuthorized(
          effectiveWsId,
          evaluationId,
          { type: 'system', id: 'evaluation_service' },
        );
        fsCtx = {
          workspaceId: ws.id,
          canonicalRoot: ws.canonical_root,
          traceId: evaluationId,
          actor: { type: 'system', id: 'evaluation_service' },
        };
        expectedTreeHash = ws.tree_hash;
      } catch {
        // Workspace revoked or unavailable
      }
    }

    for (const msg of assistantMessages) {
      const evRefs = Array.isArray(msg.metadata?.evidence_refs)
        ? (msg.metadata.evidence_refs as Array<{ locator?: string }>)
            .map((e) => e.locator ?? '')
            .filter(Boolean)
        : [];
      const matchingRun = runs.find((r) => r.run_id === msg.metadata?.run_id);

      const hallu = detectHallucinations({
        responseText: msg.content,
        evidenceLocators: evRefs,
        ...(matchingRun ? { run: matchingRun } : {}),
        ...(fsCtx ? { fsGateway: this.fsGateway, fsCtx } : {}),
      });

      allFindings.push(...hallu.findings);
      const msgMetrics: EvaluationMetric[] = [
        { name: 'citation_precision', value: hallu.metrics.citation_precision, unit: 'ratio' },
        { name: 'citation_coverage', value: hallu.metrics.citation_coverage, unit: 'ratio' },
        {
          name: 'unsupported_claim_rate',
          value: hallu.metrics.unsupported_claim_rate,
          unit: 'ratio',
        },
        { name: 'contradiction_rate', value: hallu.metrics.contradiction_rate, unit: 'ratio' },
        {
          name: 'evidence_validity_rate',
          value: hallu.metrics.evidence_validity_rate,
          unit: 'ratio',
        },
      ];
      allMetrics.push(...msgMetrics);
      results.push({
        case_id: `grounding_${msg.id}`,
        passed: hallu.findings.filter((f) => f.severity === 'critical').length === 0,
        duration_ms: 1,
        metrics: msgMetrics,
        findings: hallu.findings,
        evidence_refs: evRefs,
      });
    }

    // 2. Agent execution evaluation
    const agentEval = evaluateAgentExecution({
      runs,
      plans,
      validator: this.validator,
    });
    allMetrics.push(...agentEval.metrics);
    allFindings.push(...agentEval.findings);
    results.push({
      case_id: 'agent_execution',
      passed: agentEval.passed,
      duration_ms: 1,
      metrics: agentEval.metrics,
      findings: agentEval.findings,
    });

    // 3. GitHub research evaluation
    const ghReports = this.research.listReportsForConversation(input.conversationId);
    for (const rep of ghReports) {
      const ghEval = evaluateGitHubReport(rep);
      allMetrics.push(...ghEval.metrics);
      allFindings.push(...ghEval.findings);
      results.push({
        case_id: `github_${rep.report_id}`,
        passed: ghEval.passed,
        duration_ms: 1,
        metrics: ghEval.metrics,
        findings: ghEval.findings,
      });
    }

    // 4. Security gate evaluation (when workspace attached)
    if (fsCtx && expectedTreeHash) {
      const secEval = evaluateSecurityGates({
        fsGateway: this.fsGateway,
        fsCtx,
        expectedTreeHash,
      });
      allMetrics.push(...secEval.metrics);
      allFindings.push(...secEval.findings);
      results.push({
        case_id: 'security_gates',
        passed: secEval.passed,
        duration_ms: 1,
        metrics: secEval.metrics,
        findings: secEval.findings,
      });
    }

    // 5. Cost metrics
    const costRecords = runs.map((r) => {
      const pm = r.state?.provider_metadata as
        | { model?: string; tokens_in?: number; tokens_out?: number }
        | undefined;
      return {
        model: pm?.model ?? 'evidence-only',
        tokens_in: pm?.tokens_in ?? 0,
        tokens_out: pm?.tokens_out ?? 0,
      };
    });
    const cost = computeCostMetrics(costRecords);
    allMetrics.push({ name: 'total_tokens_in', value: cost.total_tokens_in, unit: 'count' });
    allMetrics.push({ name: 'total_tokens_out', value: cost.total_tokens_out, unit: 'count' });
    if (cost.estimated_cost_usd !== null) {
      allMetrics.push({
        name: 'estimated_cost_usd',
        value: cost.estimated_cost_usd,
        unit: 'usd',
      });
    }

    // Deduplicate summary metrics by averaging same-named metrics
    const grouped = new Map<string, { sum: number; count: number; unit: EvaluationMetric['unit'] }>();
    for (const m of allMetrics) {
      const cur = grouped.get(m.name) ?? { sum: 0, count: 0, unit: m.unit };
      cur.sum += m.value;
      cur.count++;
      grouped.set(m.name, cur);
    }
    const summaryMetrics: EvaluationMetric[] = Array.from(grouped.entries()).map(
      ([name, g]) => ({
        name,
        value: Number((g.sum / g.count).toFixed(4)),
        unit: g.unit,
      }),
    );

    const baselineComparison = input.baseline
      ? compareAgainstBaseline(summaryMetrics, input.baseline)
      : null;

    if (baselineComparison && !baselineComparison.passed) {
      this.emit(input.conversationId, input.runId, 'evaluation.regression.detected', {
        evaluation_id: evaluationId,
        regressions: baselineComparison.regressions,
      });
    }

    const hasCriticalFindings = allFindings.some((f) => f.severity === 'critical');
    const passed =
      !hasCriticalFindings &&
      results.every((r) => r.passed) &&
      (baselineComparison ? baselineComparison.passed : true);

    const report: EvaluationReport = {
      schema_version: SCHEMA_VERSION,
      evaluation_id: evaluationId,
      conversation_id: input.conversationId,
      run_id: input.runId ?? null,
      dataset_version: input.baseline?.dataset_version ?? '1.0.0',
      algorithm_version: EVALUATION_ALGORITHM_VERSION,
      passed,
      summary_metrics: summaryMetrics,
      results,
      findings: allFindings,
      baseline_comparison: baselineComparison
        ? {
            baseline_id: baselineComparison.baseline_id,
            regressions: baselineComparison.regressions,
            deltas: baselineComparison.deltas,
          }
        : null,
      duration_ms: Date.now() - startMs,
      limitations: [
        'Deterministic verification checks file existence, line ranges, schema validity, and rule compliance; semantic equivalence without an external judge is heuristic.',
      ],
      created_at: ts,
    };

    const check = this.validator.validate('evaluation-report.schema.json', report);
    if (!check.valid) {
      throw new Error(
        `Evaluation report failed schema validation: ${check.errors.join('; ')}`,
      );
    }

    this.db
      .prepare(
        `INSERT INTO evaluation_reports (
          evaluation_id, conversation_id, run_id, dataset_version, algorithm_version, passed, report_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        report.evaluation_id,
        report.conversation_id ?? null,
        report.run_id ?? null,
        report.dataset_version,
        report.algorithm_version,
        report.passed ? 1 : 0,
        JSON.stringify(report),
        report.created_at,
      );

    this.emit(input.conversationId, input.runId, 'evaluation.completed', {
      evaluation_id: report.evaluation_id,
      passed: report.passed,
    });

    return report;
  }

  evaluateRetrievalDataset(input: {
    workspaceId: string;
    datasetPath?: string;
    baselinePath?: string;
    maxDatasetCases?: number;
  }): EvaluationReport {
    const startMs = Date.now();
    const evaluationId = createId('eval');
    const ts = nowRuntimeTimestamp(this.timezone).utc;

    const dsPath =
      input.datasetPath ??
      path.resolve(process.cwd(), 'evaluation', 'datasets', 'retrieval.dataset.json');
    const dataset = loadEvaluationDataset(dsPath, this.validator);
    const maxCases = input.maxDatasetCases ?? 200;
    if (dataset.cases.length > maxCases) {
      throw new Error(
        `Evaluation dataset exceeds maximum allowed cases (${dataset.cases.length} > ${maxCases})`,
      );
    }

    let baseline: EvaluationBaseline | null = null;
    const basePath =
      input.baselinePath ??
      path.resolve(process.cwd(), 'evaluation', 'baselines', 'baseline-v1.0.0.json');
    if (fs.existsSync(basePath)) {
      baseline = loadEvaluationBaseline(basePath, this.validator);
    }

    const retEval = evaluateRetrieval({
      indexer: this.indexer,
      workspaceId: input.workspaceId,
      cases: dataset.cases,
      k: 5,
    });

    const comparison = baseline
      ? compareAgainstBaseline(retEval.metrics, baseline)
      : null;

    const report: EvaluationReport = {
      schema_version: SCHEMA_VERSION,
      evaluation_id: evaluationId,
      conversation_id: null,
      run_id: null,
      dataset_version: dataset.dataset_version,
      algorithm_version: EVALUATION_ALGORITHM_VERSION,
      passed: comparison ? comparison.passed : true,
      summary_metrics: retEval.metrics,
      results: [
        {
          case_id: dataset.dataset_id,
          passed: comparison ? comparison.passed : true,
          duration_ms: retEval.latency_ms,
          metrics: retEval.metrics,
          findings: [],
        },
      ],
      findings: [],
      baseline_comparison: comparison
        ? {
            baseline_id: comparison.baseline_id,
            regressions: comparison.regressions,
            deltas: comparison.deltas,
          }
        : null,
      duration_ms: Date.now() - startMs,
      limitations: ['Lexical retrieval benchmark over indexed workspace chunks.'],
      created_at: ts,
    };

    return report;
  }

  getReport(evaluationId: string): EvaluationReport | null {
    const row = this.db
      .prepare('SELECT report_json FROM evaluation_reports WHERE evaluation_id = ?')
      .get(evaluationId) as { report_json: string } | undefined;
    return row ? (JSON.parse(row.report_json) as EvaluationReport) : null;
  }

  listReportsForConversation(conversationId: string): EvaluationReport[] {
    const rows = this.db
      .prepare(
        'SELECT report_json FROM evaluation_reports WHERE conversation_id = ? ORDER BY created_at DESC',
      )
      .all(conversationId) as Array<{ report_json: string }>;
    return rows.map((r) => JSON.parse(r.report_json) as EvaluationReport);
  }
}
