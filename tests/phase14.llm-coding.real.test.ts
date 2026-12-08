import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AutonomousCodingAgent } from '../src/agents/coding/codingAgent.js';
import { AuditLogger } from '../src/audit/auditLogger.js';
import { ExecutionService } from '../src/execution/executionService.js';
import { ReadOnlyFsGateway } from '../src/fs/readOnlyFsGateway.js';
import { BIG_PICKLE_MODEL_ID } from '../src/llm/providers/bigPickle.config.js';
import { OpenCodeCliProvider } from '../src/llm/providers/opencodeCli.provider.js';
import { LLMRouter } from '../src/llm/router/llmRouter.js';
import { validateCodingTaskCompletion } from '../src/orchestration/completionValidator.js';
import { openSqliteStore } from '../src/db/sqlite.js';

const cliProbe = new OpenCodeCliProvider({
  config: {
    schema_version: '1.0.0',
    provider_id: 'opencode-cli',
    model: BIG_PICKLE_MODEL_ID,
    base_url: 'https://opencode.ai/cli',
    enabled: true,
    priority: 1,
    timeout_ms: 120_000,
    max_retries: 0,
    supports_streaming: true,
  },
});

const detection = await cliProbe.detectCli();
const health = detection.installed ? await cliProbe.healthCheck() : { status: 'unavailable' };
const liveReady = detection.installed && health.status === 'healthy';

describe('Phase 14 (Real Integration) — Live OpenCode Big Pickle Autonomous Coding on Public Python CLI', () => {
  it.skipIf(!liveReady)(
    'clones simonw/sqlite-utils, runs baseline pytest, generates & applies a genuine Big Pickle patch, verifies tests + CLI, and cleans up',
    async () => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chronix-p14-real-'));
      const store = openSqliteStore(path.join(tmpRoot, 'p14-real.db'));
      const audit = new AuditLogger(store.db, 'UTC');
      const fsGateway = new ReadOnlyFsGateway(audit);
      const execSvc = new ExecutionService({
        db: store.db,
        audit,
        tmpRoot: path.join(tmpRoot, 'isolated'),
      });
      const router = new LLMRouter({ providers: [cliProbe], audit });
      const agent = new AutonomousCodingAgent({
        executionService: execSvc,
        fsGateway,
        originalWorkspaceRoot: process.cwd(),
        router,
        maxRepairAttempts: 3,
      });

      try {
        const res = await agent.executeAutonomousRepoTask({
          selectedRepo: {
            full_name: 'simonw/sqlite-utils',
            html_url: 'https://github.com/simonw/sqlite-utils',
            clone_url: 'https://github.com/simonw/sqlite-utils.git',
            primary_language: 'Python',
            default_branch: 'main',
            score: 96,
            suitability_status: 'suitable',
            evidence_refs: ['ev_01P14SQLITEUTILS'],
            rationale: 'Public Click-based Python CLI with pytest suite and Apache-2.0 license',
          },
          userRequest:
            'Implement Click subcommand `chronix-info` in `sqlite_utils/cli.py`. Its installed CLI stdout must equal exactly `{"tool":"sqlite-utils","chronix":"verified"}`. Add `tests/test_chronix_info.py` using `CliRunner` to assert exit code 0, exact stdout, and command registration in `docs/cli-reference.rst`. Add a rendered user-visible section in `docs/cli.rst` with a heading, short description, and code-block example; test that section too. Use the actual neighboring conventions and never put the command only inside an RST comment. Keep all existing commands and tests working.',
          runId: 'run_01P14REAL000000000000001',
          taskId: 'task_01P14REAL000000000000001',
          stepId: 'step_01P14REAL000000000000001',
        });

        const baselineStage = res.stages.find((s) => s.stage === 'baseline_test');
        const finalTestStage = [...res.stages].reverse().find((s) => s.stage === 'test');
        const docsRenderStage = [...res.stages].reverse().find((s) => s.stage === 'docs_render');
        const cliStage = [...res.stages].reverse().find((s) => s.stage === 'cli_verify');
        const cleanupStage = [...res.stages].reverse().find((s) => s.stage === 'cleanup');
        const commandForStage = (stage: typeof baselineStage) =>
          res.commands.find((command) => command.execution_id === stage?.execution_id);
        const baselineCommand = commandForStage(baselineStage);
        const finalTestCommand = commandForStage(finalTestStage);
        const docsRenderCommand = commandForStage(docsRenderStage);
        const cliCommand = res.commands.find((command) => command.execution_id === cliStage?.execution_id);
        const docsCliDiff = res.generated_patch_diff.split('diff --git a/docs/cli.rst').at(1) ?? '';
        const implementationDiff = res.generated_patch_diff.split('diff --git a/sqlite_utils/cli.py').at(1) ?? '';
        const modelGeneratedImplementation = res.generated_patch_history?.some((entry) =>
          entry.model_response.includes('sqlite_utils/cli.py'),
        );
        const modelGeneratedDocumentation = res.generated_patch_history?.some((entry) =>
          entry.model_response.includes('docs/cli.rst'),
        );
        const cleanupPathAbsent = Boolean(res.cleanup_path && !fs.existsSync(res.cleanup_path));

        console.log(
          'PHASE14_REAL_EVIDENCE:',
          JSON.stringify({
            status: res.record.status,
            files_inspected: res.files_inspected,
            modified_upstream_files: res.modified_upstream_files,
            created_test_files: res.created_test_files,
            repair_attempts: res.repair_attempts,
            baseline_stage: baselineStage,
            baseline_command: baselineCommand,
            final_test_stage: finalTestStage,
            final_test_command: finalTestCommand,
            regression_commands: res.stages
              .filter((stage) => stage.stage === 'regression_test')
              .map((stage) => commandForStage(stage)),
            docs_render_stage: docsRenderStage,
            docs_render_command: docsRenderCommand,
            rendered_documentation_evidence: res.rendered_documentation_evidence,
            cli_stage: cliStage,
            cli_output: cliCommand?.stdout,
            implementation_diff: implementationDiff,
            documentation_diff: docsCliDiff,
            generated_patch_history: res.generated_patch_history,
            big_pickle_invocation_ids: res.model_invocations.map((invocation) => invocation.execution_id),
            cleanup_stage: cleanupStage,
            cleanup_path: res.cleanup_path,
            cleanup_path_absent: cleanupPathAbsent,
            cleanup_verified: res.cleanup_verified,
            workspace_tree_hash_before: res.workspace_tree_hash_before,
            workspace_tree_hash_after: res.workspace_tree_hash_after,
            workspace_integrity_verified: res.workspace_integrity_verified,
            model_invocations: res.model_invocations,
            errors: res.record.errors,
          }),
        );

        expect(res.model_invocations.some((m) => m.status === 'succeeded' && ['opencode_cli', 'opencode-cli'].includes(m.provider) && m.model === BIG_PICKLE_MODEL_ID)).toBe(true);
        expect(res.record.status).toBe('completed');
        expect(res.modified_upstream_files.length).toBeGreaterThan(0);
        expect(res.created_test_files).toContain('tests/test_chronix_info.py');
        expect(res.generated_patch_diff.trim().length).toBeGreaterThan(0);
        expect(modelGeneratedImplementation).toBe(true);
        expect(modelGeneratedDocumentation).toBe(true);
        expect(implementationDiff).toContain('chronix-info');
        expect(implementationDiff).toContain('"tool":"sqlite-utils"');
        expect(implementationDiff).toContain('"chronix":"verified"');
        expect(res.generated_patch_diff).toContain('docs/cli-reference.rst');
        expect(docsCliDiff).toMatch(/^\+chronix-info\r?\n\+={12,}$/m);
        expect(docsCliDiff).toContain('+.. code-block:: bash');
        expect(docsCliDiff).toContain('+    sqlite-utils chronix-info');
        expect(docsCliDiff).not.toMatch(/^\+\.\.\s+(?:raw|only|include|literalinclude)::/m);
        expect(docsCliDiff).not.toMatch(/^\+\.\.\s*$/m);
        expect(docsRenderStage?.status).toBe('COMPLETED');
        expect(docsRenderStage?.exit_code).toBe(0);
        expect(res.rendered_documentation_evidence).toMatchObject({
          source_file: 'docs/cli.rst',
          rendered_file: 'docs/_build/chronix-html/cli.html',
          hierarchy: ['index', 'cli', 'chronix-info'],
          section_id: 'chronix-info',
          heading: 'chronix-info',
          heading_level: 'h2',
          command_example: 'sqlite-utils chronix-info',
        });
        expect(res.rendered_documentation_evidence?.description.length).toBeGreaterThan(12);
        expect(res.rendered_documentation_evidence?.html_excerpt).toContain('<section id="chronix-info">');
        expect(cliCommand?.stdout.trim()).toBe('{"tool":"sqlite-utils","chronix":"verified"}');
        expect(baselineStage?.exit_code).toBe(0);
        expect(baselineCommand?.stdout).toMatch(/passed/);
        expect(finalTestStage?.exit_code).toBe(0);
        expect(finalTestCommand?.stdout).toMatch(/passed/);
        expect(cliStage?.status).toBe('COMPLETED');
        expect(cliStage?.exit_code).toBe(0);
        expect(cleanupStage?.status).toBe('COMPLETED');
        expect(cleanupPathAbsent).toBe(true);
        expect(res.cleanup_verified).toBe(true);
        expect(res.workspace_tree_hash_before).toMatch(/^[a-f0-9]{64}$/);
        expect(res.workspace_tree_hash_after).toBe(res.workspace_tree_hash_before);
        expect(res.workspace_integrity_verified).toBe(true);

        const validation = validateCodingTaskCompletion(res, {
          suitabilityVerified: true,
          requireCliVerification: true,
        });
        expect(validation.status).toBe('COMPLETED');
      } finally {
        store.close();
        fs.rmSync(tmpRoot, { recursive: true, force: true });
        const outerCleanupVerified = !fs.existsSync(tmpRoot);
        console.log(
          'PHASE14_OUTER_CLEANUP_EVIDENCE:',
          JSON.stringify({ path: tmpRoot, verified_absent: outerCleanupVerified }),
        );
        expect(outerCleanupVerified).toBe(true);
      }
    },
    // The agent may use its three permitted repair attempts; each real CLI
    // model generation is bounded at 120s, so five minutes is not enough to
    // observe the honest terminal result on a cold public-repository run.
    720_000,
  );
});
