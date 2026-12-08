import { execFileSync } from 'node:child_process';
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
import { validatePlanCompletion } from '../src/orchestration/completionValidator.js';
import { evaluateRepositorySuitability } from '../src/research/suitabilityGate.js';
import type { GitHubEvidence, GitHubRepository, Plan } from '../src/types/contracts.js';
import { SCHEMA_VERSION } from '../src/utils/runtime.js';

describe('Phase 13 — False-Completion Prevention, CLI Suitability Gate & Upstream Verification', () => {
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chronix-p13-'));
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('1. rejects non-CLI repository webis-de/small-text for CLI tasks and blocks downstream execution', async () => {
    const repo: GitHubRepository = {
      schema_version: SCHEMA_VERSION,
      full_name: 'webis-de/small-text',
      owner: 'webis-de',
      name: 'small-text',
      html_url: 'https://github.com/webis-de/small-text',
      description: 'Active Learning for Text Classification in Python',
      is_private: false,
      archived: false,
      default_branch: 'main',
      primary_language: 'Python',
      languages: { Python: 100000 },
      license: 'MIT',
      stars: 500,
      forks: 50,
      open_issues: 5,
      topics: ['active-learning', 'nlp'],
      timestamps: {
        createdAt: '2020-01-01T00:00:00Z',
        updatedAt: '2026-11-01T00:00:00Z',
        pushedAt: '2026-11-01T00:00:00Z',
        lastCommitAt: '2026-11-01T00:00:00Z',
        searchedAt: '2026-12-04T00:00:00Z',
        retrievedAt: '2026-12-04T00:00:00Z',
      },
      freshness: {
        classification: 'Recently active',
        days_since_last_activity: 30,
        activity_signal_source: 'latest_commit',
        reason: 'Recent commit',
      },
    };
    const evidence: GitHubEvidence[] = [
      {
        schema_version: SCHEMA_VERSION,
        evidence_id: 'ev_01P13SMALLTEXT00000000001',
        repository: 'webis-de/small-text',
        technology: 'Python',
        strength: 'dependency_manifest',
        status: 'verified',
        source_url: 'https://github.com/webis-de/small-text/blob/main/pyproject.toml',
        file_path: 'pyproject.toml',
        line_range: '1-10',
        retrieved_at: '2026-12-04T00:00:00Z',
        claim: 'Python declared in pyproject.toml',
      },
    ];

    const gate = evaluateRepositorySuitability({
      repo,
      evidence,
      query: 'Research GitHub Python CLI repositories, clone and implement a CLI feature',
      manifestContent: '[project]\nname = "small-text"\ndependencies = ["numpy", "pytest"]\n',
      rootEntries: ['pyproject.toml', 'small_text', 'tests'],
    });
    expect(gate.suitable).toBe(false);
    expect(gate.has_cli_entrypoint).toBe(false);
    expect(gate.reasons.some((r) => /CLI entry point/i.test(r))).toBe(true);

    // Also verify ResearchService -> Orchestrator blocks execution when only non-CLI repo is found
    const ghFetch = (async (input: string | URL) => {
      const url = input.toString();
      if (url.includes('/search/repositories')) {
        return new Response(
          JSON.stringify({
            total_count: 1,
            incomplete_results: false,
            items: [
              {
                full_name: 'webis-de/small-text',
                name: 'small-text',
                owner: { login: 'webis-de' },
                html_url: 'https://github.com/webis-de/small-text',
                description: 'Active learning library',
                private: false,
                archived: false,
                default_branch: 'main',
                language: 'Python',
                license: { spdx_id: 'MIT' },
                stargazers_count: 500,
                forks_count: 50,
                open_issues_count: 5,
                topics: ['python'],
                created_at: '2020-01-01T00:00:00Z',
                updated_at: '2026-11-01T00:00:00Z',
                pushed_at: '2026-11-01T00:00:00Z',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/repos/webis-de/small-text')) {
        return new Response(
          JSON.stringify({
            full_name: 'webis-de/small-text',
            name: 'small-text',
            owner: { login: 'webis-de' },
            html_url: 'https://github.com/webis-de/small-text',
            description: 'Active learning library',
            private: false,
            archived: false,
            default_branch: 'main',
            language: 'Python',
            license: { spdx_id: 'MIT' },
            stargazers_count: 500,
            forks_count: 50,
            open_issues_count: 5,
            topics: ['python'],
            created_at: '2020-01-01T00:00:00Z',
            updated_at: '2026-11-01T00:00:00Z',
            pushed_at: '2026-11-01T00:00:00Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/languages')) {
        return new Response(JSON.stringify({ Python: 100000 }), { status: 200 });
      }
      if (url.includes('/commits')) {
        return new Response(
          JSON.stringify([{ sha: 'abc', commit: { committer: { date: '2026-11-01T00:00:00Z' } } }]),
          { status: 200 },
        );
      }
      if (url.endsWith('/contents')) {
        return new Response(
          JSON.stringify([
            { name: 'pyproject.toml', path: 'pyproject.toml', type: 'file' },
            { name: 'tests', path: 'tests', type: 'dir' },
          ]),
          { status: 200 },
        );
      }
      if (url.endsWith('/contents/pyproject.toml')) {
        return new Response(
          JSON.stringify({
            type: 'file',
            encoding: 'base64',
            path: 'pyproject.toml',
            content: Buffer.from('[project]\nname = "small-text"\n').toString('base64'),
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    }) as typeof fetch;

    const sessionSecret = 'p13-session-secret-1234567890123456';
    const rt = bootstrapRuntime({
      dataDir: tmpRoot,
      dbPath: path.join(tmpRoot, 'p13.db'),
      sessionSecret,
      encryptionKey: 'p13-enc-key-1234567890123456789012',
      githubFetch: ghFetch,
    });
    try {
      const convRes = await rt.app.request('/api/conversations', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${sessionSecret}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ title: 'CLI Gate Reject Test', workspace_id: null }),
      });
      const convId = ((await convRes.json()) as { conversation: { id: string } }).conversation.id;
      const { completion } = rt.orchestrator.startRun({
        conversationId: convId,
        userRequest: 'Research GitHub Python CLI repositories, clone and run tests.',
        workspaceId: null,
        traceId: 'task_p13_gate',
      });
      await completion;

      const runsRes = await rt.app.request(`/api/conversations/${convId}/runs`, {
        headers: { Authorization: `Bearer ${sessionSecret}` },
      });
      const runs = (await runsRes.json()) as {
        plans: Array<{ status: string; steps: Array<{ agent: string; status: string }> }>;
      };
      const plan = runs.plans[0]!;
      expect(plan.status).toBe('failed');
      expect(plan.steps.find((s) => s.agent === 'execution')?.status).toBe('blocked');
    } finally {
      rt.store.close();
    }
  });

  it('2. centralized completionValidator rejects plans where a required step was skipped or unverified', () => {
    const basePlan: Plan = {
      schema_version: SCHEMA_VERSION,
      plan_id: 'plan_01P13VALID00000000000001',
      conversation_id: 'conv_01P13VALID00000000000001',
      task_id: 'task_01P13VALID00000000000001',
      goal: 'Verify CLI task',
      status: 'active',
      created_at: '2026-12-04T00:00:00Z',
      updated_at: '2026-12-04T00:00:00Z',
      steps: [
        {
          schema_version: SCHEMA_VERSION,
          step_id: 'step_01P13VALID00000000000001',
          index: 0,
          title: 'Research GitHub',
          agent: 'research',
          status: 'completed',
        },
        {
          schema_version: SCHEMA_VERSION,
          step_id: 'step_01P13VALID00000000000002',
          index: 1,
          title: 'Verify installed CLI',
          agent: 'planner',
          status: 'skipped',
        },
      ],
    };

    const result = validatePlanCompletion(basePlan);
    expect(result.valid).toBe(false);
    expect(result.finalPlanStatus).toBe('failed');
    expect(result.reasons[0]).toContain('was skipped');
  });

  it('3. executes full Python CLI workflow on real local git repo: baseline pytest, genuine upstream edit, post-change pytest, installed CLI --help, cleanup, and integrity', async () => {
    // Create a genuine local Python CLI repo and bare clone source in tmpRoot
    const workRepo = path.join(tmpRoot, 'upstream-src');
    const bareRepo = path.join(tmpRoot, 'upstream-bare.git');
    fs.mkdirSync(path.join(workRepo, 'src', 'mycli'), { recursive: true });
    fs.mkdirSync(path.join(workRepo, 'tests'), { recursive: true });

    fs.writeFileSync(
      path.join(workRepo, 'pyproject.toml'),
      `[build-system]
requires = ["setuptools>=61.0"]
build-backend = "setuptools.build_meta"

[project]
name = "mycli"
version = "0.1.0"
requires-python = ">=3.10"

[project.scripts]
mycli = "mycli.cli:main"

[tool.setuptools.packages.find]
where = ["src"]
`,
    );
    fs.writeFileSync(path.join(workRepo, 'src', 'mycli', '__init__.py'), '__version__ = "0.1.0"\n');
    fs.writeFileSync(
      path.join(workRepo, 'src', 'mycli', 'cli.py'),
      `import sys


def greet(name: str) -> str:
    return f"Hello, {name}!"


def main(argv: list[str] | None = None) -> int:
    args = argv if argv is not None else sys.argv[1:]
    if "--help" in args or "-h" in args:
        print("Usage: mycli [--help]")
        return 0
    print(greet("world"))
    return 0
`,
    );
    fs.writeFileSync(
      path.join(workRepo, 'tests', 'test_cli.py'),
      `from mycli.cli import greet, main


def test_greet():
    assert greet("Chronix") == "Hello, Chronix!"


def test_main_help():
    assert main(["--help"]) == 0
`,
    );

    execFileSync('git', ['init', '-b', 'main'], { cwd: workRepo });
    execFileSync('git', ['config', 'user.email', 'test@chronix.local'], { cwd: workRepo });
    execFileSync('git', ['config', 'user.name', 'Chronix Test'], { cwd: workRepo });
    execFileSync('git', ['add', '.'], { cwd: workRepo });
    execFileSync('git', ['commit', '-m', 'Initial CLI repo'], { cwd: workRepo });
    execFileSync('git', ['clone', '--bare', workRepo, bareRepo]);

    const store = openSqliteStore(path.join(tmpRoot, 'p13-cli.db'));
    const audit = new AuditLogger(store.db, 'UTC');
    const fsGateway = new ReadOnlyFsGateway(audit);
    const execSvc = new ExecutionService({
      db: store.db,
      audit,
      tmpRoot: path.join(tmpRoot, 'isolated'),
    });
    const mockRouter = {
      listProviders: () => [{ provider_id: 'opencode-cli', model: 'opencode/big-pickle', enabled: true }],
      generate: async () => ({
        text: JSON.stringify({
          summary: 'Add chronix_feature_summary helper and --chronix-status flag',
          edits: [
            {
              file: 'src/mycli/cli.py',
              action: 'modify',
              content: `import sys


def greet(name: str) -> str:
    return f"Hello, {name}!"


def chronix_feature_summary() -> str:
    return "chronix-verified"


def main(argv: list[str] | None = None) -> int:
    args = argv if argv is not None else sys.argv[1:]
    if "--help" in args or "-h" in args:
        print("Usage: mycli [--help] [--chronix-status]")
        return 0
    if "--chronix-status" in args:
        print(chronix_feature_summary())
        return 0
    print(greet("world"))
    return 0
`,
            },
            {
              file: 'tests/test_cli.py',
              action: 'modify',
              content: `from mycli.cli import chronix_feature_summary, greet, main


def test_greet():
    assert greet("Chronix") == "Hello, Chronix!"


def test_main_help():
    assert main(["--help"]) == 0


def test_chronix_feature_summary():
    assert chronix_feature_summary() == "chronix-verified"
    assert main(["--chronix-status"]) == 0
`,
            },
          ],
          test_commands: ['pytest -q tests/test_cli.py'],
          cli_verification_commands: ['--help', '--chronix-status'],
        }),
        model: 'opencode/big-pickle',
        provider: 'opencode_cli',
        finish_reason: 'stop',
        token_usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30 },
        latency_ms: 15,
      }),
    };
    const agent = new AutonomousCodingAgent({
      executionService: execSvc,
      fsGateway,
      originalWorkspaceRoot: process.cwd(),
      router: mockRouter as unknown as import('../src/llm/router/llmRouter.js').LLMRouter,
    });

    try {
      const res = await agent.executeAutonomousRepoTask({
        selectedRepo: {
          full_name: 'local/mycli',
          html_url: 'https://github.com/local/mycli',
          clone_url: bareRepo,
          primary_language: 'Python',
          default_branch: 'main',
          score: 95,
          suitability_status: 'Compatible',
          evidence_refs: ['ev_01P13LOCAL00000000000001'],
          rationale: 'Verified Python CLI repo',
        },
        userRequest: 'Clone Python CLI repository, run baseline tests, modify upstream source, run regression tests, verify CLI --help, and clean up.',
        runId: 'run_01P13CLI0000000000000001',
        taskId: 'task_01P13CLI0000000000000001',
        stepId: 'step_01P13CLI0000000000000001',
        extraAllowedRoots: [tmpRoot],
      });

      console.log('PHASE13_CLI_EVIDENCE:', JSON.stringify({
        status: res.record.status,
        modified_upstream_files: res.modified_upstream_files,
        stages: res.stages.map((s) => ({ stage: s.stage, status: s.status, exit_code: s.exit_code, execution_id: s.execution_id })),
        cleanup_verified: res.cleanup_verified,
        workspace_integrity_verified: res.workspace_integrity_verified,
      }));

      expect(res.record.status).toBe('completed');
      expect(res.modified_upstream_files).toContain('src/mycli/cli.py');
      expect(res.stages.find((s) => s.stage === 'baseline_test')?.status).toBe('COMPLETED');
      expect(res.stages.find((s) => s.stage === 'implement')?.status).toBe('COMPLETED');
      expect(res.stages.find((s) => s.stage === 'test')?.status).toBe('COMPLETED');
      expect(res.stages.find((s) => s.stage === 'cli_verify')?.status).toBe('COMPLETED');
      expect(res.cleanup_verified).toBe(true);
      expect(res.workspace_integrity_verified).toBe(true);
    } finally {
      store.close();
    }
  }, 180_000);

  it('4. completionValidator rejects all required failure states (failed, blocked, not_executed, not_verified, skipped required)', () => {
    const cases: Array<{ status: Plan['steps'][number]['status']; title: string; agent: Plan['steps'][number]['agent'] }> = [
      { status: 'failed', title: 'Run baseline tests', agent: 'execution' },
      { status: 'blocked', title: 'Implement upstream feature', agent: 'execution' },
      { status: 'not_verified', title: 'Run post-change regression tests', agent: 'execution' },
      { status: 'not_executed', title: 'Verify installed CLI', agent: 'execution' },
      { status: 'skipped', title: 'Verify cleanup', agent: 'planner' },
    ];

    for (const c of cases) {
      const plan: Plan = {
        schema_version: SCHEMA_VERSION,
        plan_id: 'plan_01P13CASES0000000000001',
        conversation_id: 'conv_01P13CASES0000000000001',
        task_id: 'task_01P13CASES0000000000001',
        goal: 'Verify failure rejection',
        status: 'active',
        created_at: '2026-12-05T00:00:00Z',
        updated_at: '2026-12-05T00:00:00Z',
        steps: [
          {
            schema_version: SCHEMA_VERSION,
            step_id: 'step_01P13CASES0000000000001',
            index: 0,
            title: 'Research GitHub',
            agent: 'research',
            status: 'completed',
          },
          {
            schema_version: SCHEMA_VERSION,
            step_id: 'step_01P13CASES0000000000002',
            index: 1,
            title: c.title,
            agent: c.agent,
            status: c.status,
          },
        ],
      };
      const check = validatePlanCompletion(plan);
      expect(check.valid).toBe(false);
      expect(check.finalPlanStatus).toBe('failed');
    }
  });

  it('5. aborts before upstream edits when baseline tests fail and cleans up temp dir', async () => {
    const workRepo = path.join(tmpRoot, 'failing-baseline-src');
    const bareRepo = path.join(tmpRoot, 'failing-baseline-bare.git');
    fs.mkdirSync(path.join(workRepo, 'src', 'badcli'), { recursive: true });
    fs.mkdirSync(path.join(workRepo, 'tests'), { recursive: true });
    fs.writeFileSync(
      path.join(workRepo, 'pyproject.toml'),
      '[build-system]\nrequires = ["setuptools>=61.0"]\nbuild-backend = "setuptools.build_meta"\n[project]\nname = "badcli"\nversion = "0.1.0"\n[project.scripts]\nbadcli = "badcli.cli:main"\n[tool.setuptools.packages.find]\nwhere = ["src"]\n',
    );
    fs.writeFileSync(path.join(workRepo, 'src', 'badcli', '__init__.py'), '');
    fs.writeFileSync(path.join(workRepo, 'src', 'badcli', 'cli.py'), 'def main():\n    return 0\n');
    fs.writeFileSync(path.join(workRepo, 'tests', 'test_fail.py'), 'def test_broken():\n    assert 1 == 2\n');

    execFileSync('git', ['init', '-b', 'main'], { cwd: workRepo });
    execFileSync('git', ['config', 'user.email', 'test@chronix.local'], { cwd: workRepo });
    execFileSync('git', ['config', 'user.name', 'Chronix Test'], { cwd: workRepo });
    execFileSync('git', ['add', '.'], { cwd: workRepo });
    execFileSync('git', ['commit', '-m', 'Failing baseline'], { cwd: workRepo });
    execFileSync('git', ['clone', '--bare', workRepo, bareRepo]);

    const store = openSqliteStore(path.join(tmpRoot, 'p13-fail-base.db'));
    const audit = new AuditLogger(store.db, 'UTC');
    const execSvc = new ExecutionService({
      db: store.db,
      audit,
      tmpRoot: path.join(tmpRoot, 'isolated-fail'),
    });
    const stubRouter = {
      listProviders: () => [{ provider_id: 'opencode-cli', model: 'opencode/big-pickle', enabled: true }],
      generate: async () => {
        throw new Error('Should not be invoked when baseline tests fail');
      },
    };
    const agent = new AutonomousCodingAgent({
      executionService: execSvc,
      router: stubRouter as unknown as import('../src/llm/router/llmRouter.js').LLMRouter,
    });
    try {
      const res = await agent.executeAutonomousRepoTask({
        selectedRepo: {
          full_name: 'local/badcli',
          html_url: 'https://github.com/local/badcli',
          clone_url: bareRepo,
          primary_language: 'Python',
          default_branch: 'main',
          score: 90,
          suitability_status: 'Compatible',
          evidence_refs: ['ev_01P13FAIL00000000000001'],
          rationale: 'Local test fixture',
        },
        userRequest: 'Clone Python CLI and implement feature',
        runId: 'run_01P13FAIL000000000000001',
        taskId: 'task_01P13FAIL000000000000001',
        stepId: 'step_01P13FAIL000000000000001',
        extraAllowedRoots: [tmpRoot],
      });

      expect(res.record.status).toBe('failed');
      expect(res.stages.find((s) => s.stage === 'baseline_test')?.status).toBe('FAILED');
      expect(res.modified_upstream_files).toEqual([]);
      expect(res.cleanup_verified).toBe(true);
    } finally {
      store.close();
    }
  }, 180_000);
});
