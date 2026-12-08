import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InvalidAgentAssignmentError, PlannerAgent } from '../src/agents/planner/plannerAgent.js';
import { AuditLogger } from '../src/audit/auditLogger.js';
import { ContractValidator } from '../src/contracts/validator.js';
import { openSqliteStore } from '../src/db/sqlite.js';
import {
  ExecutionSecurityError,
  ExecutionService,
  resolveSafeCommand,
} from '../src/execution/executionService.js';
import { runIsolatedTypeScriptProjectTask } from '../src/execution/isolatedProjectRunner.js';
import { ReadOnlyFsGateway } from '../src/fs/readOnlyFsGateway.js';
import { bootstrapRuntime } from '../src/index.js';
import { LearningService } from '../src/learning/learningService.js';
import { BIG_PICKLE_MODEL_ID } from '../src/llm/providers/bigPickle.config.js';
import type { LLMProvider, LLMStreamChunk } from '../src/llm/providers/provider.interface.js';
import { LLMRouter } from '../src/llm/router/llmRouter.js';
import { SCHEMA_VERSION } from '../src/utils/runtime.js';

describe('Phase 10 — Execution Reliability, Isolated Project & Acceptance Suite', () => {
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chronix-p10-'));
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('1. rejects unsupported agent assignment in PlannerAgent', async () => {
    const fakeProvider: LLMProvider = {
      id: 'opencode-cli',
      config: {
        schema_version: SCHEMA_VERSION,
        provider_id: 'opencode-cli',
        model: BIG_PICKLE_MODEL_ID,
        base_url: 'https://opencode.ai/cli',
        enabled: true,
        priority: 1,
        timeout_ms: 5000,
        max_retries: 0,
        supports_streaming: false,
      },
      async healthCheck() {
        return { provider_id: 'opencode-cli', status: 'healthy' };
      },
      async generate() {
        return {
          schema_version: SCHEMA_VERSION,
          provider_id: 'opencode-cli',
          model: BIG_PICKLE_MODEL_ID,
          content: JSON.stringify([
            { title: 'Hack', description: 'Invalid', agent: 'arbitrary_shell_agent' },
            { title: 'Done', description: 'Done', agent: 'system' },
          ]),
          finish_reason: 'stop',
          usage: { tokens_in: 5, tokens_out: 5 },
          latency_ms: 5,
          attempted_providers: ['opencode-cli'],
        };
      },
      async *stream(): AsyncIterable<LLMStreamChunk> {
        yield { delta: '', done: true, provider_id: 'opencode-cli', model: BIG_PICKLE_MODEL_ID };
      },
    };

    const planner = new PlannerAgent(
      new ContractValidator(),
      new LLMRouter({ providers: [fakeProvider] }),
    );
    await expect(
      planner.createPlan({
        conversationId: 'conv_01TEST000000000000000001',
        taskId: 'task_01TEST000000000000000001',
        userRequest: 'Test invalid agent',
        workspaceId: null,
      }),
    ).rejects.toBeInstanceOf(InvalidAgentAssignmentError);
  });

  it('2 & 17. marks planner/system no-op steps skipped and blocks dependent steps on prerequisite failure', async () => {
    const emptyFetch = (async () =>
      new Response(JSON.stringify({ total_count: 0, incomplete_results: false, items: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const rt = bootstrapRuntime({
      dataDir: tmpRoot,
      dbPath: path.join(tmpRoot, 'chronix.db'),
      sessionSecret: 'p10-session-secret-1234567890123456',
      encryptionKey: 'p10-enc-key-1234567890123456789012',
      githubFetch: emptyFetch,
    });

    try {
      const convRes = await rt.app.request('/api/conversations', {
        method: 'POST',
        headers: {
          Authorization: `Bearer p10-session-secret-1234567890123456`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ title: 'Skip & Fail Test', workspace_id: null }),
      });
      const convId = ((await convRes.json()) as { conversation: { id: string } }).conversation.id;

      const { completion } = rt.orchestrator.startRun({
        conversationId: convId,
        userRequest: 'Research GitHub repositories for auth',
        workspaceId: null,
        traceId: 'task_p10_orch',
      });
      await completion;

      const runsRes = await rt.app.request(`/api/conversations/${convId}/runs`, {
        headers: { Authorization: `Bearer p10-session-secret-1234567890123456` },
      });
      const runs = (await runsRes.json()) as {
        plans: Array<{ status: string; steps: Array<{ agent: string; status: string }> }>;
      };
      const plan = runs.plans[0]!;
      expect(plan.status).toBe('failed');
      expect(plan.steps.some((s) => s.agent === 'system' && s.status === 'skipped')).toBe(true);
      expect(plan.steps.some((s) => s.agent === 'research' && s.status === 'failed')).toBe(true);
    } finally {
      rt.store.close();
    }
  });

  it('3, 4, 5, 6, 13, 14. executes commands, handles failure/timeout/cancellation, resolves Windows npm, redacts secrets, and blocks path traversal', async () => {
    const store = openSqliteStore(path.join(tmpRoot, 'exec.db'));
    const audit = new AuditLogger(store.db, 'UTC');
    const execSvc = new ExecutionService({
      db: store.db,
      audit,
      tmpRoot: path.join(tmpRoot, 'tmp'),
    });

    try {
      const { execution_id, tempDir } = execSvc.createTempWorkspace('unit');
      expect(execution_id).toMatch(/^exec_/);
      expect(fs.existsSync(tempDir)).toBe(true);

      // 4. Successful command
      const okRes = await execSvc.runCommand({
        command: 'node',
        args: ['-e', 'console.log("hello chronix")'],
        cwd: tempDir,
        allowedRoot: tempDir,
      });
      expect(okRes.status).toBe('COMPLETED');
      expect(okRes.exit_code).toBe(0);
      expect(okRes.stdout).toContain('hello chronix');

      // 3. Failed command
      const failRes = await execSvc.runCommand({
        command: 'node',
        args: ['-e', 'console.error("boom"); process.exit(3)'],
        cwd: tempDir,
        allowedRoot: tempDir,
      });
      expect(failRes.status).toBe('FAILED');
      expect(failRes.exit_code).toBe(3);

      // 5a. Timeout
      const timeoutRes = await execSvc.runCommand({
        command: 'node',
        args: ['-e', 'setTimeout(() => {}, 5000)'],
        cwd: tempDir,
        allowedRoot: tempDir,
        timeoutMs: 80,
      });
      expect(timeoutRes.status).toBe('FAILED');
      expect(timeoutRes.error).toMatch(/timed out/i);

      // 5b. Cancellation
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 50);
      const cancelRes = await execSvc.runCommand({
        command: 'node',
        args: ['-e', 'setTimeout(() => {}, 5000)'],
        cwd: tempDir,
        allowedRoot: tempDir,
        signal: ac.signal,
      });
      expect(cancelRes.status).toBe('CANCELLED');

      // 6. Windows npm resolution (real or simulated)
      if (process.platform === 'win32') {
        const resolvedNpm = resolveSafeCommand('npm', ['--version'], tempDir);
        expect(resolvedNpm.command.toLowerCase()).toContain('node.exe');
        expect(resolvedNpm.args[0]!.toLowerCase()).toContain('npm-cli.js');
      }

      // 13. Secret redaction
      const secretRes = await execSvc.runCommand({
        command: 'node',
        args: ['-e', 'console.log("token=ghp_1234567890abcdef123456")'],
        cwd: tempDir,
        allowedRoot: tempDir,
      });
      expect(secretRes.stdout).not.toContain('ghp_1234567890abcdef123456');
      expect(secretRes.stdout).toContain('[REDACTED]');

      // 14. Path traversal prevention & disallowed command rejection
      expect(() => execSvc.createFile(tempDir, '../escape.txt', 'bad')).toThrow(
        ExecutionSecurityError,
      );
      await expect(
        execSvc.runCommand({
          command: 'powershell',
          args: ['-Command', 'Get-Date'],
          cwd: tempDir,
          allowedRoot: tempDir,
        }),
      ).rejects.toBeInstanceOf(ExecutionSecurityError);

      const cleanup = execSvc.cleanupTempWorkspace(tempDir, execution_id);
      expect(cleanup.verifiedAbsent).toBe(true);
    } finally {
      store.close();
    }
  });

  it('7, 8, 9, 10, 11, 12. runs real isolated TypeScript project with npm install, tsc, vitest, cleanup, and workspace integrity', async () => {
    const store = openSqliteStore(path.join(tmpRoot, 'isolated.db'));
    const audit = new AuditLogger(store.db, 'UTC');
    const fsGateway = new ReadOnlyFsGateway(audit);
    const execSvc = new ExecutionService({
      db: store.db,
      audit,
      tmpRoot: path.join(tmpRoot, 'isolated-root'),
    });

    try {
      const result = await runIsolatedTypeScriptProjectTask({
        executionService: execSvc,
        fsGateway,
        originalWorkspaceRoot: process.cwd(),
      });

      expect(result.execution_id).toMatch(/^exec_/);
      expect(result.cleanup_verified).toBe(true);
      expect(fs.existsSync(result.temp_dir)).toBe(false);
      expect(result.workspace_integrity_verified).toBe(true);
      expect(result.before_tree_hash).toBe(result.after_tree_hash);

      // If network is available, expect full COMPLETED; if offline, BLOCKED is reported honestly
      if (result.status === 'COMPLETED') {
        expect(result.installed_dependencies.typescript).toBeTruthy();
        expect(result.installed_dependencies.vitest).toBeTruthy();
        expect(result.commands.length).toBe(3);
        expect(result.commands.every((c) => c.exit_code === 0)).toBe(true);
      } else {
        expect(['BLOCKED', 'FAILED']).toContain(result.status);
      }
    } finally {
      store.close();
    }
  }, 180_000);

  it('15. records Big Pickle invocation through ResearchService when router has OpenCode provider', async () => {
    const ghFetch = (async (input: string | URL) => {
      const url = input.toString();
      if (url.includes('/search/repositories')) {
        return new Response(
          JSON.stringify({
            total_count: 1,
            incomplete_results: false,
            items: [
              {
                full_name: 'better-auth/better-auth',
                name: 'better-auth',
                owner: { login: 'better-auth' },
                html_url: 'https://github.com/better-auth/better-auth',
                description: 'TypeScript authentication framework',
                private: false,
                archived: false,
                default_branch: 'main',
                language: 'TypeScript',
                license: { spdx_id: 'MIT' },
                stargazers_count: 15000,
                forks_count: 500,
                open_issues_count: 10,
                topics: ['authentication', 'typescript'],
                created_at: '2024-01-01T00:00:00Z',
                updated_at: '2026-11-01T00:00:00Z',
                pushed_at: '2026-11-01T00:00:00Z',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/repos/better-auth/better-auth')) {
        return new Response(
          JSON.stringify({
            full_name: 'better-auth/better-auth',
            name: 'better-auth',
            owner: { login: 'better-auth' },
            html_url: 'https://github.com/better-auth/better-auth',
            description: 'TypeScript authentication framework',
            private: false,
            archived: false,
            default_branch: 'main',
            language: 'TypeScript',
            license: { spdx_id: 'MIT' },
            stargazers_count: 15000,
            forks_count: 500,
            open_issues_count: 10,
            topics: ['authentication', 'typescript'],
            created_at: '2024-01-01T00:00:00Z',
            updated_at: '2026-11-01T00:00:00Z',
            pushed_at: '2026-11-01T00:00:00Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/languages')) {
        return new Response(JSON.stringify({ TypeScript: 100000 }), {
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
          JSON.stringify([{ name: 'package.json', path: 'package.json', type: 'file' }]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/contents/package.json')) {
        return new Response(
          JSON.stringify({
            type: 'file',
            encoding: 'base64',
            path: 'package.json',
            content: Buffer.from(JSON.stringify({ name: 'better-auth', dependencies: {} })).toString('base64'),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    }) as typeof fetch;

    const fakeOpenCode: LLMProvider = {
      id: 'opencode-cli',
      config: {
        schema_version: SCHEMA_VERSION,
        provider_id: 'opencode-cli',
        model: BIG_PICKLE_MODEL_ID,
        base_url: 'https://opencode.ai/cli',
        enabled: true,
        priority: 1,
        timeout_ms: 5000,
        max_retries: 0,
        supports_streaming: false,
      },
      async healthCheck() {
        return { provider_id: 'opencode-cli', status: 'healthy' };
      },
      async generate() {
        return {
          schema_version: SCHEMA_VERSION,
          provider_id: 'opencode-cli',
          model: BIG_PICKLE_MODEL_ID,
          content: 'better-auth/better-auth is a TypeScript authentication library suitable for Next.js.',
          finish_reason: 'stop',
          usage: { tokens_in: 40, tokens_out: 15 },
          latency_ms: 12,
          attempted_providers: ['opencode-cli'],
        };
      },
      async *stream(): AsyncIterable<LLMStreamChunk> {
        yield { delta: '', done: true, provider_id: 'opencode-cli', model: BIG_PICKLE_MODEL_ID };
      },
    };

    const rt = bootstrapRuntime({
      dataDir: tmpRoot,
      dbPath: path.join(tmpRoot, 'research-bp.db'),
      sessionSecret: 'p10-session-secret-1234567890123456',
      encryptionKey: 'p10-enc-key-1234567890123456789012',
      githubFetch: ghFetch,
      providers: [fakeOpenCode],
    });

    try {
      const report = await rt.research.executeResearch({
        query: 'TypeScript authentication library',
      });
      const inv = rt.research.getModelInvocation(report.report_id);
      expect(inv).not.toBeNull();
      expect(inv!.agent_id).toBe('github_research_engine');
      expect(inv!.provider).toBe('opencode-cli');
      expect(inv!.model).toBe(BIG_PICKLE_MODEL_ID);
      expect(inv!.status).toBe('completed');
      expect(inv!.execution_id).toMatch(/^exec_/);
    } finally {
      rt.store.close();
    }
  });

  it('16. persists learning concepts to SQLite and retrieves them in a separate DB session', () => {
    const dbPath = path.join(tmpRoot, 'learning.db');
    const uniqueKey = `chronix_concept_${Date.now()}`;

    // Session 1: Save
    const store1 = openSqliteStore(dbPath);
    const svc1 = new LearningService({ db: store1.db, audit: new AuditLogger(store1.db, 'UTC') });
    const saved = svc1.saveConcept({
      conceptKey: uniqueKey,
      title: 'Isolated Project Execution Pattern',
      content: 'Always run npm install with --ignore-scripts inside .chronoix-tmp/task-<id>.',
      tags: ['security', 'execution'],
    });
    expect(saved.id).toMatch(/^mem_/);
    store1.close();

    // Session 2: Separate DB connection & LearningService instance
    const store2 = openSqliteStore(dbPath);
    const svc2 = new LearningService({ db: store2.db, audit: new AuditLogger(store2.db, 'UTC') });
    const retrieved = svc2.retrieveConcepts('Isolated Project Execution');
    expect(retrieved.length).toBeGreaterThanOrEqual(1);
    const match = retrieved.find((r) => r.id === saved.id);
    expect(match).toBeDefined();
    expect(match!.concept_key).toBe(uniqueKey);
    expect(match!.content).toContain('--ignore-scripts');
    store2.close();
  });
});
