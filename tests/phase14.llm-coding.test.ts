import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AutonomousCodingAgent,
  boundModelContext,
  composeRepairPrompt,
  discoverIntegrationFiles,
  documentationPathsReferencedByTest,
  failureReferencedPythonFiles,
  integrationContextGaps,
  integrationRole,
  isRepeatedPatch,
  numberedClosestContext,
  numberedCliContext,
  numberedLineWindow,
  numberedRelevantContext,
  requestedCliSubcommand,
  validateRenderedCliDocumentation,
} from '../src/agents/coding/codingAgent.js';
import {
  applyUnifiedDiffToContent,
  applyPatchWithSnapshot,
  parseLlmPatchResponse,
  PatchValidationError,
  rollbackPatch,
  validatePatchPlan,
} from '../src/agents/coding/patchManager.js';
import { AuditLogger } from '../src/audit/auditLogger.js';
import { ExecutionService } from '../src/execution/executionService.js';
import { ReadOnlyFsGateway } from '../src/fs/readOnlyFsGateway.js';
import type { LLMRouter } from '../src/llm/router/llmRouter.js';
import { validateCodingTaskCompletion } from '../src/orchestration/completionValidator.js';
import { openSqliteStore } from '../src/db/sqlite.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createLocalPythonCliBareRepo(rootDir: string): { workRepo: string; bareRepo: string } {
  const workRepo = path.join(rootDir, 'work-cli');
  const bareRepo = path.join(rootDir, 'bare-cli.git');
  fs.mkdirSync(path.join(workRepo, 'src', 'samplecli'), { recursive: true });
  fs.mkdirSync(path.join(workRepo, 'tests'), { recursive: true });

  fs.writeFileSync(
    path.join(workRepo, 'pyproject.toml'),
    `[build-system]
requires = ["setuptools>=61"]
build-backend = "setuptools.build_meta"

[project]
name = "samplecli"
version = "0.1.0"
requires-python = ">=3.10"

[project.scripts]
samplecli = "samplecli.cli:main"

[tool.setuptools.packages.find]
where = ["src"]
`,
  );
  fs.writeFileSync(path.join(workRepo, 'src', 'samplecli', '__init__.py'), '__version__ = "0.1.0"\n');
  fs.writeFileSync(
    path.join(workRepo, 'src', 'samplecli', 'cli.py'),
    `import sys


def greet(name: str) -> str:
    return f"Hello, {name}!"


def main(argv: list[str] | None = None) -> int:
    args = argv if argv is not None else sys.argv[1:]
    if "--help" in args or "-h" in args:
        print("Usage: samplecli [--help]")
        return 0
    print(greet("world"))
    return 0
`,
  );
  fs.writeFileSync(
    path.join(workRepo, 'tests', 'test_cli.py'),
    `from samplecli.cli import greet, main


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
  return { workRepo, bareRepo };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('Phase 14 — Genuine LLM-Driven Coding & Safety Gates', () => {
  it('applies exact unified diff hunks and rejects stale hunk context', () => {
    const original = 'alpha\nbeta\ngamma\n';
    const diff = '@@ -1,3 +1,3 @@\n alpha\n-beta\n+beta-updated\n gamma\n';
    expect(applyUnifiedDiffToContent(original, diff)).toBe('alpha\nbeta-updated\ngamma\n');
    expect(() => applyUnifiedDiffToContent(original, diff.replace('-beta', '-wrong'))).toThrow(/mismatch/);
  });

  it('matches unified diff context in CRLF files and preserves their original line endings', () => {
    const original = 'alpha\r\nbeta\r\ngamma\r\n';
    const diff = '@@ -1,3 +1,3 @@\n alpha\n-beta\n+beta-updated\n gamma\n';
    expect(applyUnifiedDiffToContent(original, diff)).toBe('alpha\r\nbeta-updated\r\ngamma\r\n');
  });

  it('discovers command, documentation, and test integration evidence and identifies incomplete context', () => {
    const repoDir = makeTempDir('chronix-p14-map-');
    fs.mkdirSync(path.join(repoDir, 'src', 'samplecli'), { recursive: true });
    fs.mkdirSync(path.join(repoDir, 'tests'), { recursive: true });
    fs.mkdirSync(path.join(repoDir, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'src', 'samplecli', 'cli.py'), '@cli.command()\ndef hello(): pass\n');
    fs.writeFileSync(path.join(repoDir, 'tests', 'test_docs.py'), 'def test_command_documented(): assert "hello" in docs\n');
    fs.writeFileSync(path.join(repoDir, 'docs', 'cli.md'), '# hello command\n');

    const files = discoverIntegrationFiles(repoDir, 'Add hello CLI command and document it');
    expect(files).toContain('src/samplecli/cli.py');
    expect(files).toContain('tests/test_docs.py');
    expect(files).toContain('docs/cli.md');
    expect(integrationRole('tests/test_docs.py', 'document command registry')).toContain('test');
    expect(failureReferencedPythonFiles('FAILED tests/test_docs.py::test_command_documented - AssertionError')).toEqual(['tests/test_docs.py']);
    expect(integrationContextGaps(['tests/test_docs.py'])).toEqual([
      'command implementation/registration',
      'CLI documentation registry',
    ]);
    expect(integrationContextGaps(files)).toEqual([]);
  });

  it('rejects invalid search snippets without changing the target and inserts documentation with actual unified context', () => {
    const repoDir = makeTempDir('chronix-p14-doc-registry-');
    fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(repoDir, 'tests'), { recursive: true });
    fs.mkdirSync(path.join(repoDir, 'docs'), { recursive: true });
    const sourcePath = path.join(repoDir, 'src', 'cli.py');
    const docsPath = path.join(repoDir, 'docs', 'cli-reference.rst');
    const source = 'def plugins_list():\n    return []\n';
    const docs = 'Commands\n========\n\n.. _cli_ref_plugins:\n\nPlugins\n-------\n\n.. _cli_ref_views:\n\nViews\n-----\n';
    fs.writeFileSync(sourcePath, source);
    fs.writeFileSync(docsPath, docs);
    const invalidPlan = {
      summary: 'stale source snippet',
      edits: [
        { file_path: 'src/cli.py', action: 'modify' as const, search: 'def plugin_listing():', replace: 'def plugin_listing(): pass' },
        { file_path: 'tests/test_feature.py', action: 'create' as const, content: 'def test_feature(): assert True\n' },
      ],
    };
    expect(() => applyPatchWithSnapshot(repoDir, invalidPlan)).toThrow(/Search snippet not found/);
    expect(fs.readFileSync(sourcePath, 'utf8')).toBe(source);
    const currentDocs = fs.readFileSync(docsPath, 'utf8');
    const rejected = numberedClosestContext('docs/cli-reference.rst', currentDocs, '.. _cli_ref_chronix-info:\n\nChronix info\n------------');
    expect(rejected).toContain('.. _cli_ref_plugins:');
    expect(rejected).toContain('.. _cli_ref_views:');
    const patch = '@@ -4,6 +4,12 @@\n .. _cli_ref_plugins:\n \n Plugins\n -------\n \n+.. _cli_ref_chronix_info:\n+\n+Chronix info\n+------------\n+\n .. _cli_ref_views:\n';
    const updated = applyUnifiedDiffToContent(currentDocs, patch);
    expect(updated).toContain('.. _cli_ref_chronix_info:');
    expect(updated).toContain('.. _cli_ref_views:');
  });

  it('rejects repeated patch responses instead of consuming repair attempts on unchanged output', () => {
    const fingerprints = new Set<string>();
    const first = { summary: 'patch', edits: [{ file_path: 'src/a.py', action: 'modify' }] };
    expect(isRepeatedPatch(first, fingerprints)).toBe(false);
    expect(isRepeatedPatch(first, fingerprints)).toBe(true);
    expect(isRepeatedPatch({ ...first, summary: 'new evidence response' }, fingerprints)).toBe(true);
    const equivalentEdits = { summary: 'different summary', edits: first.edits };
    expect(isRepeatedPatch(equivalentEdits, fingerprints)).toBe(true);
  });

  it('recovers exact numbered source lines around a stale hunk location', () => {
    const source = Array.from({ length: 80 }, (_, i) => `line-${i + 1}`).join('\n');
    const context = numberedLineWindow('docs/cli-reference.rst', source, 40, 2);
    expect(context).toContain('38: line-38');
    expect(context).toContain('40: line-40');
    expect(context).toContain('42: line-42');
  });

  it('finds numbered actual source context nearest a rejected model snippet', () => {
    const source = 'first\n\ndef plugins_list():\n    click.echo("plugins")\n\nlast\n';
    const context = numberedClosestContext('sqlite_utils/cli.py', source, 'def plugins_list():\n    click.echo("plugins")');
    expect(context).toContain('3: def plugins_list():');
    expect(context).toContain('4:     click.echo("plugins")');
  });

  it('keeps command-registration and neighboring docs entries in the bounded repository context', () => {
    const cli = [
      'import click',
      '',
      '@cli.command()',
      'def info():',
      '    click.echo("info")',
      '',
      '@cli.command(name="plugins")',
      'def plugins_list():',
      '    click.echo("plugins")',
    ].join('\n');
    const docs = [
      'CLI reference',
      '=============',
      '',
      '.. _cli_ref_plugins:',
      '',
      'Plugins',
      '-------',
      '',
      '.. _cli_ref_views:',
      '',
      'Views',
      '-----',
    ].join('\n');
    const cliContext = numberedCliContext('sqlite_utils/cli.py', cli, 2_000);
    const docsContext = numberedRelevantContext('docs/cli-reference.rst', docs, 2_000);
    const full = boundModelContext(
      ['- sqlite_utils/cli.py: command registration', '- docs/cli-reference.rst: documentation registry'],
      ['### pyproject.toml\n' + 'p'.repeat(1_000), `### docs/cli-reference.rst\n${docsContext}`, `### sqlite_utils/cli.py\n${cliContext}`],
      4_000,
    );
    expect(cliContext).toContain('3: @cli.command()');
    expect(cliContext).toContain('7: @cli.command(name="plugins")');
    expect(docsContext).toContain('4: .. _cli_ref_plugins:');
    expect(docsContext).toContain('9: .. _cli_ref_views:');
    expect(full.indexOf('### sqlite_utils/cli.py')).toBeLessThan(full.indexOf('### docs/cli-reference.rst'));
    expect(full).toContain('9: .. _cli_ref_views:');
  });

  it('resolves the documentation files actually read by the upstream command registry test', () => {
    const testSource = `docs_path = Path(__file__).parent.parent / "docs"
    for doc in ("cli.rst", "plugins.rst"):
        rst += (docs_path / doc).read_text()
    def test_commands_are_documented():
        assert command in documented_commands
`;
    expect(documentationPathsReferencedByTest(testSource)).toEqual(['docs/cli.rst', 'docs/plugins.rst']);
    const cliDocs = Array.from({ length: 3_100 }, (_, index) => `line ${index + 1}`).join('\n') +
      '\n.. _cli_uninstall:\n\nUninstall\n---------\n\n    sqlite-utils uninstall beautifulsoup4\n';
    const actualTail = numberedRelevantContext('docs/cli.rst', cliDocs, 1_500);
    expect(actualTail).toContain('.. _cli_uninstall:');
    expect(actualTail).toContain('sqlite-utils uninstall beautifulsoup4');
    expect(actualTail).toContain('3101: .. _cli_uninstall:');
  });

  it('accepts only a visible top-level RST command section that survives as rendered h2 prose and a real example', () => {
    const rstSource = `.. _cli_chronix_info:

chronix-info
============

Print the Chronix verification record as exact JSON for automated checks.

.. code-block:: bash

    sqlite-utils chronix-info
`;
    const renderedHtml = `<main><section id="chronix-info">
<h2>chronix-info<a class="headerlink" href="#chronix-info">#</a></h2>
<p>Print the Chronix verification record as exact JSON for automated checks.</p>
<div class="highlight-bash"><pre>sqlite-utils chronix-info</pre></div>
</section></main>`;
    const evidence = validateRenderedCliDocumentation({
      rstSource,
      indexSource: '.. toctree::\n   cli\n   cli-reference\n',
      renderedHtml,
      command: 'chronix-info',
      cliScript: 'sqlite-utils',
    });
    expect(evidence.hierarchy).toEqual(['index', 'cli', 'chronix-info']);
    expect(evidence.heading_level).toBe('h2');
    expect(evidence.description).toContain('exact JSON');
    expect(evidence.command_example).toBe('sqlite-utils chronix-info');
    expect(requestedCliSubcommand('Implement Click subcommand `chronix-info` in sqlite_utils/cli.py')).toBe('chronix-info');
  });

  it('rejects nested, commented, raw, or non-rendered documentation substitutes', () => {
    const html = `<section id="chronix-info"><h3>chronix-info</h3><p>A description long enough.</p><pre>sqlite-utils chronix-info</pre></section>`;
    const nestedRst = `chronix-info
------------

A description long enough.

.. code-block:: bash

    sqlite-utils chronix-info
`;
    expect(() => validateRenderedCliDocumentation({
      rstSource: nestedRst,
      indexSource: '.. toctree::\n   cli\n',
      renderedHtml: html,
      command: 'chronix-info',
      cliScript: 'sqlite-utils',
    })).toThrow(/top-level '=' underline/);

    const rawRst = `chronix-info
============

A description long enough.

.. raw:: html

.. code-block:: bash

    sqlite-utils chronix-info
`;
    expect(() => validateRenderedCliDocumentation({
      rstSource: rawRst,
      indexSource: '.. toctree::\n   cli\n',
      renderedHtml: html,
      command: 'chronix-info',
      cliScript: 'sqlite-utils',
    })).toThrow(/hidden, raw, or included/);
  });

  it('includes the complete failing test evidence and actual docs context within the Windows prompt bound', () => {
    const prompt = composeRepairPrompt({
      attempt: 1,
      maxAttempts: 3,
      failureEvidence: 'FAILED tests/test_docs.py::test_commands_are_documented[chronix-info]\nAssertionError at tests/test_docs.py:34\n' + 'Traceback evidence '.repeat(60),
      featureRequest: 'Add chronix-info and its docs registration',
      integrationMap: ['- docs/cli.rst: command docs', '- docs/cli-reference.rst: command reference'],
      fileContextBlocks: [
        '### docs/cli-reference.rst (actual command registry lines)\n12: .. _cli_ref_plugins:',
        '### tests/test_docs.py (repair context)\n18: for doc in ("cli.rst", "plugins.rst"):',
        '### docs/cli.rst (repair context)\n3057: sqlite-utils uninstall beautifulsoup4',
      ],
    });
    expect(prompt).toContain('FAILED tests/test_docs.py::test_commands_are_documented[chronix-info]');
    expect(prompt).toContain('Traceback evidence');
    expect(prompt).toContain('docs/cli.rst (repair context)');
    expect(prompt).toContain('3057: sqlite-utils uninstall beautifulsoup4');
    expect(prompt.length).toBeLessThan(28_000);
  });

  it('bounds repository context while retaining the integration map for Windows CLI invocation', () => {
    const context = boundModelContext(['- src/cli.py: command registry', '- docs/cli.md: command reference'], ['x'.repeat(20_000)], 4_000);
    expect(context.length).toBeLessThanOrEqual(4_000);
    expect(context).toContain('src/cli.py');
    expect(context).toContain('docs/cli.md');
  });

  it('1. Rejects unsafe patch paths (absolute, traversal, .git, .venv, chronix_ext) and supports clean rollback', () => {
    const repoDir = makeTempDir('chronix-p14-patch-');
    fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'src', 'app.py'), 'def ok():\n    return 1\n');

    expect(() =>
      validatePatchPlan({
        summary: 'abs',
        edits: [{ file: '/etc/passwd', action: 'modify', content: 'x' }],
        test_commands: [],
        cli_verification_commands: [],
      }),
    ).toThrow(PatchValidationError);

    expect(() =>
      validatePatchPlan({
        summary: 'traversal',
        edits: [{ file: '../escape.py', action: 'create', content: 'x' }],
        test_commands: [],
        cli_verification_commands: [],
      }),
    ).toThrow(PatchValidationError);

    expect(() =>
      validatePatchPlan({
        summary: 'forbidden git',
        edits: [{ file: '.git/config', action: 'modify', content: 'x' }],
        test_commands: [],
        cli_verification_commands: [],
      }),
    ).toThrow(PatchValidationError);

    expect(() =>
      validatePatchPlan({
        summary: 'forbidden chronix_ext',
        edits: [{ file: 'chronix_ext/hack.py', action: 'create', content: 'x' }],
        test_commands: [],
        cli_verification_commands: [],
      }),
    ).toThrow(PatchValidationError);

    const parsed = parseLlmPatchResponse(
      '```json\n{"summary":"update app","edits":[{"file":"src/app.py","action":"modify","content":"def ok():\\n    return 2\\n"},{"file":"tests/test_new.py","action":"create","content":"def test_x():\\n    assert True\\n"}],"test_commands":["pytest -q"],"cli_verification_commands":["--help"]}\n```',
    );
    const snap = applyPatchWithSnapshot(repoDir, parsed);
    expect(fs.readFileSync(path.join(repoDir, 'src', 'app.py'), 'utf8')).toContain('return 2');
    expect(fs.existsSync(path.join(repoDir, 'tests', 'test_new.py'))).toBe(true);

    rollbackPatch(repoDir, snap);
    expect(fs.readFileSync(path.join(repoDir, 'src', 'app.py'), 'utf8')).toContain('return 1');
    expect(fs.existsSync(path.join(repoDir, 'tests', 'test_new.py'))).toBe(false);
  });

  it('2. Fails BLOCKED without deterministic fallback when LLMRouter is missing', async () => {
    const tmpRoot = makeTempDir('chronix-p14-nolm-');
    const store = openSqliteStore(path.join(tmpRoot, 'nolm.db'));
    const audit = new AuditLogger(store.db, 'UTC');
    const execSvc = new ExecutionService({
      db: store.db,
      audit,
      tmpRoot: path.join(tmpRoot, 'isolated'),
    });
    const agent = new AutonomousCodingAgent({ executionService: execSvc });

    try {
      const res = await agent.executeAutonomousRepoTask({
        selectedRepo: {
          full_name: 'local/samplecli',
          html_url: 'https://github.com/local/samplecli',
          clone_url: 'https://github.com/local/samplecli.git',
          primary_language: 'Python',
          default_branch: 'main',
          score: 90,
          suitability_status: 'suitable',
          evidence_refs: ['ev_01'],
          rationale: 'Suitable CLI',
        },
        userRequest: 'Add --version flag',
        runId: 'run_01P14NOLM',
        taskId: 'task_01P14NOLM',
        stepId: 'step_01P14NOLM',
      });

      expect(res.record.status).toBe('blocked');
      expect(res.modified_upstream_files).toEqual([]);
      expect(res.stages.some((s) => s.stage === 'llm_generate' && s.status === 'BLOCKED')).toBe(true);
      const val = validateCodingTaskCompletion(res, { suitabilityVerified: true, requireCliVerification: true });
      expect(val.status).toBe('FAILED');
    } finally {
      store.close();
    }
  });

  it('3. Fails FAILED when LLM provider errors and never falls back to templates', async () => {
    const tmpRoot = makeTempDir('chronix-p14-llmerr-');
    const { bareRepo } = createLocalPythonCliBareRepo(tmpRoot);
    const store = openSqliteStore(path.join(tmpRoot, 'llmerr.db'));
    const audit = new AuditLogger(store.db, 'UTC');
    const fsGateway = new ReadOnlyFsGateway(audit);
    const execSvc = new ExecutionService({
      db: store.db,
      audit,
      tmpRoot: path.join(tmpRoot, 'isolated'),
    });
    const failingRouter = {
      generate: async () => {
        throw new Error('OpenCode CLI unavailable (simulated)');
      },
    } as unknown as LLMRouter;

    const agent = new AutonomousCodingAgent({
      executionService: execSvc,
      fsGateway,
      originalWorkspaceRoot: process.cwd(),
      router: failingRouter,
    });

    try {
      const res = await agent.executeAutonomousRepoTask({
        selectedRepo: {
          full_name: 'local/samplecli',
          html_url: 'https://github.com/local/samplecli',
          clone_url: bareRepo,
          primary_language: 'Python',
          default_branch: 'main',
          score: 90,
          suitability_status: 'suitable',
          evidence_refs: ['ev_01'],
          rationale: 'Local CLI fixture',
        },
        userRequest: 'Add --chronix-ping CLI flag',
        runId: 'run_01P14LLMERR',
        taskId: 'task_01P14LLMERR',
        stepId: 'step_01P14LLMERR',
        extraAllowedRoots: [tmpRoot],
      });

      expect(res.record.status).toBe('failed');
      expect(res.modified_upstream_files).toEqual([]);
      expect(res.cleanup_verified).toBe(true);
      expect(res.stages.find((s) => s.stage === 'llm_generate')?.status).toBe('FAILED');
      const val = validateCodingTaskCompletion(res, { suitabilityVerified: true, requireCliVerification: true });
      expect(val.status).toBe('FAILED');
    } finally {
      store.close();
    }
  });

  it('4. Iterative repair loop fixes a failing initial LLM patch on repair attempt 1 and passes independent validation', async () => {
    const tmpRoot = makeTempDir('chronix-p14-repair-ok-');
    const { bareRepo } = createLocalPythonCliBareRepo(tmpRoot);
    const store = openSqliteStore(path.join(tmpRoot, 'repair-ok.db'));
    const audit = new AuditLogger(store.db, 'UTC');
    const fsGateway = new ReadOnlyFsGateway(audit);
    const execSvc = new ExecutionService({
      db: store.db,
      audit,
      tmpRoot: path.join(tmpRoot, 'isolated'),
    });

    let callCount = 0;
    const repairPrompts: string[] = [];
    const repairRouter = {
      generate: async (request?: unknown) => {
        if (callCount > 0) repairPrompts.push(JSON.stringify(request));
        callCount += 1;
        if (callCount === 1) {
          // Initial patch introduces a deliberate assertion mismatch in test_cli.py
          return {
            text: JSON.stringify({
              summary: 'Add --chronix-ping flag (initial buggy version)',
              edits: [
                {
                  file: 'src/samplecli/cli.py',
                  action: 'modify',
                  content: `import sys


def greet(name: str) -> str:
    return f"Hello, {name}!"


def main(argv: list[str] | None = None) -> int:
    args = argv if argv is not None else sys.argv[1:]
    if "--help" in args or "-h" in args:
        print("Usage: samplecli [--help] [--chronix-ping]")
        return 0
    if "--chronix-ping" in args:
        print("pong-wrong")
        return 0
    print(greet("world"))
    return 0
`,
                },
                {
                  file: 'tests/test_cli.py',
                  action: 'modify',
                  content: `from samplecli.cli import greet, main


def test_greet():
    assert greet("Chronix") == "Hello, Chronix!"


def test_main_help():
    assert main(["--help"]) == 0


def test_chronix_ping(capsys):
    assert main(["--chronix-ping"]) == 0
    assert "pong-ok" in capsys.readouterr().out
`,
                },
              ],
              test_commands: ['pytest -q tests/test_cli.py'],
              cli_verification_commands: ['--help', '--chronix-ping'],
            }),
            model: 'opencode/big-pickle',
            provider: 'opencode_cli',
            finish_reason: 'stop',
            token_usage: { input_tokens: 100, output_tokens: 120, total_tokens: 220 },
            latency_ms: 25,
          };
        }

        // Repair attempt 1 fixes cli.py output to "pong-ok"
        return {
          text: JSON.stringify({
            summary: 'Fix --chronix-ping output to pong-ok',
            edits: [
              {
                file: 'src/samplecli/cli.py',
                action: 'modify',
                content: `import sys


def greet(name: str) -> str:
    return f"Hello, {name}!"


def main(argv: list[str] | None = None) -> int:
    args = argv if argv is not None else sys.argv[1:]
    if "--help" in args or "-h" in args:
        print("Usage: samplecli [--help] [--chronix-ping]")
        return 0
    if "--chronix-ping" in args:
        print("pong-ok")
        return 0
    print(greet("world"))
    return 0
`,
              },
              {
                file: 'tests/test_cli.py',
                action: 'modify',
                content: `from samplecli.cli import greet, main


def test_greet():
    assert greet("Chronix") == "Hello, Chronix!"


def test_main_help():
    assert main(["--help"]) == 0


def test_chronix_ping(capsys):
    assert main(["--chronix-ping"]) == 0
    assert "pong-ok" in capsys.readouterr().out
`,
              },
            ],
            test_commands: ['pytest -q tests/test_cli.py'],
            cli_verification_commands: ['--help', '--chronix-ping'],
          }),
          model: 'opencode/big-pickle',
          provider: 'opencode_cli',
          finish_reason: 'stop',
          token_usage: { input_tokens: 110, output_tokens: 120, total_tokens: 230 },
          latency_ms: 25,
        };
      },
    } as unknown as LLMRouter;

    const agent = new AutonomousCodingAgent({
      executionService: execSvc,
      fsGateway,
      originalWorkspaceRoot: process.cwd(),
      router: repairRouter,
    });

    try {
      const res = await agent.executeAutonomousRepoTask({
        selectedRepo: {
          full_name: 'local/samplecli',
          html_url: 'https://github.com/local/samplecli',
          clone_url: bareRepo,
          primary_language: 'Python',
          default_branch: 'main',
          score: 95,
          suitability_status: 'suitable',
          evidence_refs: ['ev_01'],
          rationale: 'Local CLI fixture',
        },
        userRequest: 'Add --chronix-ping flag to samplecli',
        runId: 'run_01P14REPAIR',
        taskId: 'task_01P14REPAIR',
        stepId: 'step_01P14REPAIR',
        extraAllowedRoots: [tmpRoot],
      });

      expect(res.record.status).toBe('completed');
      expect(res.model_invocations.some((m) => m.status === 'succeeded')).toBe(true);
      expect(res.repair_attempts).toHaveLength(1);
      expect(res.repair_attempts[0]?.status).toBe('completed');
      expect(repairPrompts[0]).toContain('AssertionError');
      expect(repairPrompts[0]).toContain('test_chronix_ping');
      expect(repairPrompts[0]).toContain('test_cli.py:14');
      expect(repairPrompts[0]).toContain('pong-wrong');
      expect(res.modified_upstream_files).toContain('src/samplecli/cli.py');
      expect(res.generated_patch_diff).toContain('pong-ok');
      expect(res.cleanup_verified).toBe(true);
      expect(res.workspace_integrity_verified).toBe(true);

      const val = validateCodingTaskCompletion(res, {
        suitabilityVerified: true,
        requireCliVerification: true,
      });
      expect(val.status).toBe('COMPLETED');
    } finally {
      store.close();
    }
  });

  it('5. Exhausts 3 repair attempts on persistent test failure, rolls back cleanly, and fails', async () => {
    const tmpRoot = makeTempDir('chronix-p14-repair-fail-');
    const { bareRepo } = createLocalPythonCliBareRepo(tmpRoot);
    const store = openSqliteStore(path.join(tmpRoot, 'repair-fail.db'));
    const audit = new AuditLogger(store.db, 'UTC');
    const fsGateway = new ReadOnlyFsGateway(audit);
    const execSvc = new ExecutionService({
      db: store.db,
      audit,
      tmpRoot: path.join(tmpRoot, 'isolated'),
    });

    const alwaysBrokenRouter = {
      generate: async () => ({
        text: JSON.stringify({
          summary: 'Broken test assertion',
          edits: [
            {
              file: 'src/samplecli/cli.py',
              action: 'modify',
              content: `import sys


def greet(name: str) -> str:
    return f"Hello, {name}!"


def main(argv: list[str] | None = None) -> int:
    return 0
`,
            },
            {
              file: 'tests/test_cli.py',
              action: 'modify',
              content: `def test_always_fails():
    assert 1 == 2
`,
            },
          ],
          test_commands: ['pytest -q tests/test_cli.py'],
          cli_verification_commands: ['--help'],
        }),
        model: 'opencode/big-pickle',
        provider: 'opencode_cli',
        finish_reason: 'stop',
        token_usage: { input_tokens: 50, output_tokens: 60, total_tokens: 110 },
        latency_ms: 15,
      }),
    } as unknown as LLMRouter;

    const agent = new AutonomousCodingAgent({
      executionService: execSvc,
      fsGateway,
      originalWorkspaceRoot: process.cwd(),
      router: alwaysBrokenRouter,
      maxRepairAttempts: 3,
    });

    try {
      const res = await agent.executeAutonomousRepoTask({
        selectedRepo: {
          full_name: 'local/samplecli',
          html_url: 'https://github.com/local/samplecli',
          clone_url: bareRepo,
          primary_language: 'Python',
          default_branch: 'main',
          score: 95,
          suitability_status: 'suitable',
          evidence_refs: ['ev_01'],
          rationale: 'Local CLI fixture',
        },
        userRequest: 'Add feature',
        runId: 'run_01P14REPAIRFAIL',
        taskId: 'task_01P14REPAIRFAIL',
        stepId: 'step_01P14REPAIRFAIL',
        extraAllowedRoots: [tmpRoot],
      });

      expect(res.record.status).toBe('failed');
      expect(res.repair_attempts).toHaveLength(3);
      expect(res.repair_attempts.every((r) => r.status === 'failed')).toBe(true);
      expect(res.cleanup_verified).toBe(true);
      expect(res.workspace_integrity_verified).toBe(true);

      const val = validateCodingTaskCompletion(res, {
        suitabilityVerified: true,
        requireCliVerification: true,
      });
      expect(val.status).toBe('FAILED');
    } finally {
      store.close();
    }
  });
});
