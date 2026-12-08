import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AutonomousCodingAgent } from '../src/agents/coding/codingAgent.js';
import { AuditLogger } from '../src/audit/auditLogger.js';
import { openSqliteStore } from '../src/db/sqlite.js';
import { ExecutionService } from '../src/execution/executionService.js';
import { ReadOnlyFsGateway } from '../src/fs/readOnlyFsGateway.js';
import { bootstrapRuntime } from '../src/index.js';

describe('Phase 12 — Autonomous Research → Clone → Venv → Implement → Test → Cleanup', () => {
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chronix-p12-'));
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('proceeds beyond GitHub discovery to autonomous execution and blocks execution when research fails', async () => {
    // 1. Successful research -> execution handoff (with mocked GitHub & mocked codingAgent)
    const ghFetch = (async (input: string | URL) => {
      const url = input.toString();
      if (url.includes('/search/repositories')) {
        return new Response(
          JSON.stringify({
            total_count: 1,
            incomplete_results: false,
            items: [
              {
                full_name: 'pallets/markupsafe',
                name: 'markupsafe',
                owner: { login: 'pallets' },
                html_url: 'https://github.com/pallets/markupsafe',
                description: 'Safely add untrusted strings to HTML/XML markup.',
                private: false,
                archived: false,
                default_branch: 'main',
                language: 'Python',
                license: { spdx_id: 'BSD-3-Clause' },
                stargazers_count: 1000,
                forks_count: 150,
                open_issues_count: 5,
                topics: ['python'],
                created_at: '2015-01-01T00:00:00Z',
                updated_at: '2026-11-01T00:00:00Z',
                pushed_at: '2026-11-01T00:00:00Z',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/repos/pallets/markupsafe')) {
        return new Response(
          JSON.stringify({
            full_name: 'pallets/markupsafe',
            name: 'markupsafe',
            owner: { login: 'pallets' },
            html_url: 'https://github.com/pallets/markupsafe',
            description: 'Safely add untrusted strings to HTML/XML markup.',
            private: false,
            archived: false,
            default_branch: 'main',
            language: 'Python',
            license: { spdx_id: 'BSD-3-Clause' },
            stargazers_count: 1000,
            forks_count: 150,
            open_issues_count: 5,
            topics: ['python'],
            created_at: '2015-01-01T00:00:00Z',
            updated_at: '2026-11-01T00:00:00Z',
            pushed_at: '2026-11-01T00:00:00Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/languages')) {
        return new Response(JSON.stringify({ Python: 50000 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/commits')) {
        return new Response(
          JSON.stringify([{ sha: 'abc', commit: { committer: { date: '2026-11-01T00:00:00Z' } } }]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/contents')) {
        return new Response(
          JSON.stringify([
            { name: 'pyproject.toml', path: 'pyproject.toml', type: 'file' },
            { name: 'tests', path: 'tests', type: 'dir' },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/contents/pyproject.toml')) {
        return new Response(
          JSON.stringify({
            type: 'file',
            encoding: 'base64',
            path: 'pyproject.toml',
            content: Buffer.from('[project]\nname = "MarkupSafe"\nrequires-python = ">=3.9"\n').toString('base64'),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    }) as typeof fetch;

    const sessionSecret = 'p12-session-secret-1234567890123456';
    const rt = bootstrapRuntime({
      dataDir: tmpRoot,
      dbPath: path.join(tmpRoot, 'p12.db'),
      sessionSecret,
      encryptionKey: 'p12-enc-key-1234567890123456789012',
      githubFetch: ghFetch,
    });

    // Spy on codingAgent handoff without needing network git clone in unit test
    let handedOffRepo: string | null = null;
    const origExec = (rt.orchestrator as unknown as { deps: { codingAgent?: AutonomousCodingAgent } }).deps.codingAgent!;
    origExec.executeAutonomousRepoTask = async (input) => {
      handedOffRepo = input.selectedRepo.full_name;
      return {
        record: {
          agent_id: 'autonomous_coding_agent',
          run_id: input.runId,
          task_id: input.taskId,
          status: 'completed',
          input_refs: [input.stepId, input.selectedRepo.full_name],
          tool_calls: [],
          evidence_refs: ['ev_01P12MOCK0000000000000001'],
          findings: [`Executed autonomous task on ${input.selectedRepo.full_name}`],
          started_at: new Date().toISOString(),
          completed_at: new Date().toISOString(),
          errors: [],
        },
        stages: [
          { stage: 'clone', status: 'COMPLETED', execution_id: 'exec_01P12MOCKCLONE0000000001' },
          { stage: 'install', status: 'COMPLETED', execution_id: 'exec_01P12MOCKINST00000000001' },
          { stage: 'baseline_test', status: 'COMPLETED', exit_code: 0, execution_id: 'exec_01P12MOCKBASE00000000001' },
          { stage: 'llm_generate', status: 'COMPLETED', execution_id: 'exec_01P12MOCKLLM000000000001' },
          { stage: 'implement', status: 'COMPLETED', execution_id: 'exec_01P12MOCKIMPL00000000001' },
          { stage: 'test', status: 'COMPLETED', exit_code: 0, execution_id: 'exec_01P12MOCK0000000000000001' },
          { stage: 'cleanup', status: 'COMPLETED', execution_id: 'exec_01P12MOCKCLEAN0000000001' },
        ],
        commands: [],
        model_invocations: [
          {
            agent_id: 'autonomous_coding_agent',
            execution_id: 'exec_01P12MOCKLLM000000000001',
            provider: 'opencode_cli',
            model: 'opencode/big-pickle',
            status: 'succeeded',
            duration_ms: 15,
          },
        ],
        repair_attempts: [],
        files_inspected: ['pyproject.toml', 'src/markupsafe/__init__.py'],
        modified_upstream_files: ['src/markupsafe/__init__.py'],
        created_test_files: ['tests/test_chronix.py'],
        generated_patch_diff: 'diff --git a/src/markupsafe/__init__.py b/src/markupsafe/__init__.py\n+# chronix\n',
        findings: [`Executed autonomous task on ${input.selectedRepo.full_name}`],
        evidenceItems: [
          {
            evidence_id: 'ev_01P12MOCK0000000000000001',
            locator: 'exec:exec_01P12MOCK0000000000000001',
            note: 'Mocked autonomous coding handoff',
          },
        ],
        cleanup_verified: true,
        workspace_integrity_verified: true,
      };
    };

    try {
      const convRes = await rt.app.request('/api/conversations', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${sessionSecret}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ title: 'Autonomous Python Test', workspace_id: null }),
      });
      const convId = ((await convRes.json()) as { conversation: { id: string } }).conversation.id;

      const { completion } = rt.orchestrator.startRun({
        conversationId: convId,
        userRequest:
          'Research GitHub Python repositories, clone the selected repository, create a virtual environment, install dependencies, implement a feature, and run tests.',
        workspaceId: null,
        traceId: 'task_p12_auto',
      });
      await completion;

      expect(handedOffRepo).toBe('pallets/markupsafe');

      const runsRes = await rt.app.request(`/api/conversations/${convId}/runs`, {
        headers: { Authorization: `Bearer ${sessionSecret}` },
      });
      const runs = (await runsRes.json()) as {
        plans: Array<{ status: string; steps: Array<{ agent: string; status: string }> }>;
      };
      const plan = runs.plans[0]!;
      expect(plan.status).toBe('completed');
      expect(plan.steps.find((s) => s.agent === 'research')?.status).toBe('completed');
      expect(plan.steps.find((s) => s.agent === 'execution')?.status).toBe('completed');
    } finally {
      rt.store.close();
    }

    // 2. When research fails (0 repos), execution step must be blocked (never completed)
    const emptyFetch = (async () =>
      new Response(JSON.stringify({ total_count: 0, incomplete_results: false, items: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const rtFail = bootstrapRuntime({
      dataDir: path.join(tmpRoot, 'fail'),
      dbPath: path.join(tmpRoot, 'fail.db'),
      sessionSecret,
      encryptionKey: 'p12-enc-key-1234567890123456789012',
      githubFetch: emptyFetch,
    });
    try {
      const convRes = await rtFail.app.request('/api/conversations', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${sessionSecret}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ title: 'Blocked Execution Test', workspace_id: null }),
      });
      const convId = ((await convRes.json()) as { conversation: { id: string } }).conversation.id;
      const { completion } = rtFail.orchestrator.startRun({
        conversationId: convId,
        userRequest: 'Research GitHub Python repositories, clone and run tests.',
        workspaceId: null,
        traceId: 'task_p12_block',
      });
      await completion;

      const runsRes = await rtFail.app.request(`/api/conversations/${convId}/runs`, {
        headers: { Authorization: `Bearer ${sessionSecret}` },
      });
      const runs = (await runsRes.json()) as {
        plans: Array<{ status: string; steps: Array<{ agent: string; status: string }> }>;
      };
      const plan = runs.plans[0]!;
      expect(plan.status).toBe('failed');
      expect(plan.steps.find((s) => s.agent === 'research')?.status).toBe('failed');
      expect(plan.steps.find((s) => s.agent === 'execution')?.status).toBe('blocked');
    } finally {
      rtFail.store.close();
    }
  });

  it.runIf(process.env.CHRONIX_RUN_REAL_CLONE === '1')(
    'real opt-in integration: clones public Python repo, creates venv, installs pytest, implements feature, runs tests, and cleans up',
    async () => {
      const store = openSqliteStore(path.join(tmpRoot, 'real-clone.db'));
      const audit = new AuditLogger(store.db, 'UTC');
      const fsGateway = new ReadOnlyFsGateway(audit);
      const execSvc = new ExecutionService({
        db: store.db,
        audit,
        tmpRoot: path.join(tmpRoot, 'isolated'),
      });
      const stubRouter = {
        listProviders: () => [{ provider_id: 'opencode-cli', model: 'opencode/big-pickle', enabled: true }],
        generate: async () => ({
          text: JSON.stringify({
            summary: 'Add chronix helper module test',
            edits: [
              {
                file: 'tests/test_chronix_smoke.py',
                action: 'create',
                content: 'def test_chronix_smoke():\n    assert True\n',
              },
            ],
            test_commands: ['pytest -q tests/test_chronix_smoke.py'],
            cli_verification_commands: [],
          }),
          model: 'opencode/big-pickle',
          provider: 'opencode_cli',
          finish_reason: 'stop',
          token_usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
          latency_ms: 1,
        }),
      };
      const agent = new AutonomousCodingAgent({
        executionService: execSvc,
        fsGateway,
        originalWorkspaceRoot: process.cwd(),
        router: stubRouter as unknown as import('../src/llm/router/llmRouter.js').LLMRouter,
      });

      try {
        const res = await agent.executeAutonomousRepoTask({
          selectedRepo: {
            full_name: 'pallets/markupsafe',
            html_url: 'https://github.com/pallets/markupsafe',
            clone_url: 'https://github.com/pallets/markupsafe.git',
            primary_language: 'Python',
            default_branch: 'main',
            score: 85,
            suitability_status: 'Compatible',
            evidence_refs: ['ev_01REAL000000000000000001'],
            rationale: 'Active Python library',
          },
          userRequest: 'Implement feature and run pytest',
          runId: 'run_01P12REAL000000000000001',
          taskId: 'task_01P12REAL000000000000001',
          stepId: 'step_01P12REAL000000000000001',
        });

        console.log('REAL_CLONE_STAGES:', JSON.stringify(res.stages));
        expect(res.record.status).toBe('completed');
        expect(res.cleanup_verified).toBe(true);
        expect(res.workspace_integrity_verified).toBe(true);
        expect(res.stages.find((s) => s.stage === 'clone')?.status).toBe('COMPLETED');
        expect(res.stages.find((s) => s.stage === 'venv')?.status).toBe('COMPLETED');
        expect(res.stages.find((s) => s.stage === 'install')?.status).toBe('COMPLETED');
        expect(res.stages.find((s) => s.stage === 'inspect')?.status).toBe('COMPLETED');
        expect(res.stages.find((s) => s.stage === 'implement')?.status).toBe('COMPLETED');
        expect(res.stages.find((s) => s.stage === 'test')?.status).toBe('COMPLETED');
        expect(res.stages.find((s) => s.stage === 'cleanup')?.status).toBe('COMPLETED');
      } finally {
        store.close();
      }
    },
    180_000,
  );
});
