import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChronixRuntime } from '../src/api/server.js';
import { loadAllDatasets, loadEvaluationBaseline } from '../src/evaluation/datasets/datasetLoader.js';
import { evaluateClaimsDeterministically } from '../src/evaluation/evaluators/evidenceEvaluator.js';
import { evaluateGitHubReport } from '../src/evaluation/evaluators/githubEvaluator.js';
import { detectHallucinations } from '../src/evaluation/evaluators/hallucinationDetector.js';
import { computeCostMetrics } from '../src/evaluation/metrics/costMetrics.js';
import {
  computeMRR,
  computeNDCGAtK,
  computePrecisionAtK,
  computeRecallAtK,
  type RelevanceGrade,
} from '../src/evaluation/metrics/rankingMetrics.js';
import { compareAgainstBaseline } from '../src/evaluation/regression/baselineComparator.js';
import { bootstrapRuntime } from '../src/index.js';

describe('Phase 6 — Engineering Intelligence, Evaluation & Reliability', () => {
  let tmpRoot: string;
  let workspaceDir: string;
  let runtime: ChronixRuntime;
  const sessionToken = 'phase6-test-token-1234567890';

  const authHeaders = (extra: Record<string, string> = {}) => ({
    Authorization: `Bearer ${sessionToken}`,
    ...extra,
  });

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chronix-p6-test-'));
    workspaceDir = path.join(tmpRoot, 'project');
    fs.mkdirSync(path.join(workspaceDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(workspaceDir, 'package.json'),
      JSON.stringify({
        name: 'eval-demo',
        main: 'src/index.ts',
        dependencies: { hono: '^4.6.0' },
        devDependencies: { typescript: '^5.7.0' },
      }),
    );
    fs.writeFileSync(
      path.join(workspaceDir, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { strict: true } }),
    );
    fs.writeFileSync(
      path.join(workspaceDir, 'src', 'index.ts'),
      'export function createServer() {\n  return { health: true };\n}\n',
    );
    fs.writeFileSync(path.join(workspaceDir, '.env'), 'API_KEY=secret\n');

    runtime = bootstrapRuntime({
      dataDir: path.join(tmpRoot, 'data'),
      dbPath: path.join(tmpRoot, 'data', 'chronix.db'),
      sessionSecret: sessionToken,
    });
  });

  afterEach(() => {
    runtime.store.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('loads and validates versioned golden datasets and baseline', () => {
    const datasets = loadAllDatasets(
      path.resolve(process.cwd(), 'evaluation', 'datasets'),
      runtime.validator,
    );
    expect(datasets.length).toBeGreaterThanOrEqual(3);

    const baseline = loadEvaluationBaseline(
      path.resolve(process.cwd(), 'evaluation', 'baselines', 'baseline-v1.0.0.json'),
      runtime.validator,
    );
    expect(baseline.baseline_id).toBe('baseline-v1.0.0');
  });

  it('evaluates claim grounding, invalid citations, and hallucination detection deterministically', () => {
    const res = evaluateClaimsDeterministically({
      claims: [
        {
          claim: 'Uses Hono framework',
          cited_sources: [{ file_path: 'package.json', line_start: 1, line_end: 5 }],
        },
        {
          claim: 'Uses nonexistent file',
          cited_sources: [{ file_path: 'src/does-not-exist.ts' }],
        },
      ],
      fsGateway: runtime.fsGateway,
      fsCtx: {
        workspaceId: 'ws_test',
        canonicalRoot: fs.realpathSync(workspaceDir),
        traceId: 'task_eval',
        actor: { type: 'system', id: 'eval' },
      },
    });

    expect(res.metrics.citation_precision).toBe(0.5);
    expect(res.findings.some((f) => f.category === 'missing_cited_source')).toBe(true);

    // Hallucination detector catches unverified "tests passed" claim and cancelled-run completion claim
    const hallu = detectHallucinations({
      responseText: 'All tests passed cleanly. The task completed successfully.',
      evidenceLocators: [],
      testEvidencePresent: false,
      run: {
        schema_version: '1.0.0',
        run_id: 'run_1',
        conversation_id: 'conv_1',
        status: 'cancelled',
        user_request: 'test',
        created_at: '2026-12-03T17:00:00Z',
        updated_at: '2026-12-03T17:00:01Z',
      },
    });
    expect(hallu.metrics.contradiction_rate).toBeGreaterThan(0);
    expect(hallu.findings.some((f) => f.support_status === 'Contradicted')).toBe(true);
  });

  it('computes retrieval Recall@K, Precision@K, MRR, NDCG@K, and cost metrics without inventing prices', () => {
    const retrieved = ['src/a.ts', 'src/b.ts', 'src/c.ts'];
    const relevant = new Set(['src/b.ts', 'src/d.ts']);
    const grades = new Map<string, RelevanceGrade>([
      ['src/b.ts', 3],
      ['src/d.ts', 2],
      ['src/a.ts', 1],
    ]);

    expect(computeRecallAtK(retrieved, relevant, 3)).toBe(0.5);
    expect(computePrecisionAtK(retrieved, relevant, 3)).toBe(0.3333);
    expect(computeMRR([{ retrieved, relevant }])).toBe(0.5);
    expect(computeNDCGAtK(retrieved, grades, 3)).toBeGreaterThan(0);

    const cost = computeCostMetrics([
      { model: 'unknown-custom-model', tokens_in: 1000, tokens_out: 500 },
    ]);
    expect(cost.estimated_cost_usd).toBeNull();
    expect(cost.unknown_pricing_models).toContain('unknown-custom-model');
  });

  it('catches GitHub recommendation violations and regression hard-gate failures', () => {
    const ghCheck = evaluateGitHubReport({
      schema_version: '1.0.0',
      report_id: 'rr_1',
      query: 'test',
      searched_at: '2026-12-03T17:00:00Z',
      timezone: 'UTC',
      queries_executed: ['test'],
      discovered_count: 1,
      inspected_count: 1,
      incomplete_results: false,
      repositories: [
        {
          schema_version: '1.0.0',
          full_name: 'a/b',
          owner: 'a',
          name: 'b',
          html_url: 'https://github.com/a/b',
          visibility: 'public',
          archived: true,
          default_branch: 'main',
          stars: 1,
          forks: 0,
          timestamps: {
            searchedAt: '2026-12-03T17:00:00Z',
            repositoryCreatedAt: { status: 'unavailable', reason: 'test' },
            repositoryUpdatedAt: { status: 'unavailable', reason: 'test' },
            repositoryPushedAt: { status: 'unavailable', reason: 'test' },
            lastCommitAt: { status: 'unavailable', reason: 'test' },
            retrievedAt: '2026-12-03T17:00:00Z',
          },
          freshness: {
            classification: 'Recently active', // Invalid for archived repo!
            days_since_push: 1,
            reason: 'bad',
          },
        },
      ],
      evidence: [
        {
          schema_version: '1.0.0',
          evidence_id: 'ev_1',
          repository: 'a/b',
          technology: 'LangGraph',
          strength: 'readme_mention',
          status: 'verified', // Invalid for readme_mention!
          source_url: 'https://github.com/a/b',
          file_path: 'README.md',
          retrieved_at: '2026-12-03T17:00:00Z',
          claim: 'bad',
        },
      ],
      compatibility: [],
      comparison: {
        schema_version: '1.0.0',
        scoring_version: '1.0.0',
        weights: { relevance: 0.35, implementation: 0.25, freshness: 0.2, maintenance: 0.1, completeness: 0.1 },
        entries: [],
      },
      recommendations: [],
      uncertainties: [],
    });

    expect(ghCheck.passed).toBe(false);
    expect(ghCheck.findings.some((f) => f.category === 'readme_overclaim')).toBe(true);
    expect(ghCheck.findings.some((f) => f.category === 'archived_freshness_error')).toBe(true);

    // Regression comparator catches hard-gate failure
    const reg = compareAgainstBaseline(
      [{ name: 'security_pass_rate', value: 0.75, unit: 'ratio' }],
      {
        schema_version: '1.0.0',
        baseline_id: 'base-1',
        dataset_version: '1.0.0',
        algorithm_version: '1.0.0',
        metrics: { security_pass_rate: 1.0 },
        created_at: '2026-12-03T17:00:00Z',
      },
    );
    expect(reg.passed).toBe(false);
    expect(reg.regressions[0]).toContain('Hard gate regression');
  });

  it('runs end-to-end conversation evaluation and retrieval regression via API', async () => {
    const wsRes = await runtime.app.request('/v1/workspaces', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ path: workspaceDir, name: 'eval-demo' }),
    });
    const wsId = ((await wsRes.json()) as { workspace: { id: string } }).workspace.id;

    await runtime.app.request(`/v1/workspaces/${wsId}/reindex`, {
      method: 'POST',
      headers: authHeaders(),
    });

    const convRes = await runtime.app.request('/api/conversations', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ title: 'Eval E2E', workspace_id: wsId }),
    });
    const convId = ((await convRes.json()) as { conversation: { id: string } }).conversation.id;

    const { run, completion } = runtime.orchestrator.startRun({
      conversationId: convId,
      userRequest: 'Analyze project architecture and dependencies',
      workspaceId: wsId,
      traceId: 'task_eval_e2e',
    });
    await completion;

    const evalRes = await runtime.app.request('/v1/evaluations', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        conversation_id: convId,
        run_id: run.run_id,
        workspace_id: wsId,
      }),
    });
    expect(evalRes.status).toBe(200);
    const { report } = (await evalRes.json()) as {
      report: import('../src/types/contracts.js').EvaluationReport;
    };
    expect(report.evaluation_id).toMatch(/^eval_/);
    expect(report.passed).toBe(true);

    // Persisted report is retrievable by ID and per conversation
    const getRes = await runtime.app.request(`/v1/evaluations/${report.evaluation_id}`, {
      headers: authHeaders(),
    });
    expect(getRes.status).toBe(200);

    const listRes = await runtime.app.request(`/api/conversations/${convId}/evaluations`, {
      headers: authHeaders(),
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { evaluations: unknown[] };
    expect(listBody.evaluations).toHaveLength(1);

    // Retrieval regression check against golden dataset & baseline
    const regRes = await runtime.app.request('/v1/evaluations/regression', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ workspace_id: wsId }),
    });
    expect(regRes.status).toBe(200);
    const regBody = (await regRes.json()) as {
      report: import('../src/types/contracts.js').EvaluationReport;
    };
    expect(regBody.report.passed).toBe(true);
  });
});
