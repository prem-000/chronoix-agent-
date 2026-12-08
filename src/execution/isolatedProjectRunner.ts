import fs from 'node:fs';
import path from 'node:path';
import type { ReadOnlyFsGateway } from '../fs/readOnlyFsGateway.js';
import {
  type CommandExecutionResult,
  type ExecutionService,
  type ExecutionStatus,
} from './executionService.js';

export interface IsolatedProjectTaskResult {
  execution_id: string;
  temp_dir: string;
  status: ExecutionStatus;
  installed_dependencies: Record<string, string>;
  commands: CommandExecutionResult[];
  cleanup_verified: boolean;
  workspace_integrity_verified: boolean;
  before_tree_hash?: string;
  after_tree_hash?: string;
  error?: string;
}

function readInstalledVersion(tempDir: string, pkgName: string): string | null {
  try {
    const pkgJsonPath = path.join(tempDir, 'node_modules', pkgName, 'package.json');
    if (!fs.existsSync(pkgJsonPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as { version?: string };
    return typeof parsed.version === 'string' ? parsed.version : null;
  } catch {
    return null;
  }
}

export async function runIsolatedTypeScriptProjectTask(deps: {
  executionService: ExecutionService;
  fsGateway?: ReadOnlyFsGateway;
  originalWorkspaceRoot?: string;
  runId?: string;
  taskId?: string;
  signal?: AbortSignal;
}): Promise<IsolatedProjectTaskResult> {
  const { executionService, fsGateway, originalWorkspaceRoot, runId, taskId, signal } = deps;
  const beforeTreeHash =
    fsGateway && originalWorkspaceRoot
      ? fsGateway.computeWorkspaceTreeHash(originalWorkspaceRoot)
      : undefined;

  const { execution_id: executionId, tempDir } = executionService.createTempWorkspace('ts-task');
  const commands: CommandExecutionResult[] = [];
  const installedDependencies: Record<string, string> = {};
  let finalStatus: ExecutionStatus = 'RUNNING';
  let errorMsg: string | undefined;

  try {
    executionService.createFile(
      tempDir,
      'package.json',
      JSON.stringify(
        {
          name: `chronix-isolated-${executionId}`,
          version: '1.0.0',
          private: true,
          type: 'module',
          scripts: {
            build: 'tsc --noEmit',
            test: 'vitest run',
          },
        },
        null,
        2,
      ),
    );

    executionService.createFile(
      tempDir,
      'tsconfig.json',
      JSON.stringify(
        {
          compilerOptions: {
            target: 'ES2022',
            module: 'NodeNext',
            moduleResolution: 'NodeNext',
            strict: true,
            noEmit: true,
            skipLibCheck: true,
          },
          include: ['src/**/*.ts', 'tests/**/*.ts'],
        },
        null,
        2,
      ),
    );

    executionService.createFile(
      tempDir,
      'src/mathUtil.ts',
      `export function clamp(value: number, min: number, max: number): number {
  if (min > max) {
    throw new RangeError('min must be <= max');
  }
  return Math.min(Math.max(value, min), max);
}

export function sumRange(values: number[]): number {
  return values.reduce((acc, n) => acc + n, 0);
}
`,
    );

    executionService.createFile(
      tempDir,
      'tests/mathUtil.test.ts',
      `import { describe, expect, it } from 'vitest';
import { clamp, sumRange } from '../src/mathUtil.js';

describe('mathUtil isolated project tests', () => {
  it('clamps values within bounds and throws when min > max', () => {
    expect(clamp(15, 0, 10)).toBe(10);
    expect(clamp(-3, 0, 10)).toBe(0);
    expect(() => clamp(5, 10, 0)).toThrow(RangeError);
  });

  it('sums numeric arrays accurately', () => {
    expect(sumRange([1, 2, 3, 4])).toBe(10);
    expect(sumRange([])).toBe(0);
  });
});
`,
    );

    // 1. Install TypeScript & Vitest with --ignore-scripts to isolate untrusted lifecycle scripts
    const installRes = await executionService.runCommand({
      command: 'npm',
      args: ['install', '--save-dev', 'typescript', 'vitest', '--ignore-scripts', '--no-audit', '--no-fund'],
      cwd: tempDir,
      allowedRoot: tempDir,
      agentId: 'isolated_project_runner',
      ...(runId ? { runId } : {}),
      ...(taskId ? { taskId } : {}),
      ...(signal ? { signal } : {}),
      timeoutMs: 120_000,
    });
    commands.push(installRes);

    if (installRes.status !== 'COMPLETED') {
      finalStatus = installRes.status;
      errorMsg = installRes.error ?? 'Dependency installation failed';
    } else {
      const tsVer = readInstalledVersion(tempDir, 'typescript');
      const vitestVer = readInstalledVersion(tempDir, 'vitest');
      if (tsVer) installedDependencies.typescript = tsVer;
      if (vitestVer) installedDependencies.vitest = vitestVer;

      // 2. Run TypeScript compilation
      const tscRes = await executionService.runCommand({
        command: 'tsc',
        args: ['--noEmit'],
        cwd: tempDir,
        allowedRoot: tempDir,
        agentId: 'isolated_project_runner',
        ...(runId ? { runId } : {}),
        ...(taskId ? { taskId } : {}),
        ...(signal ? { signal } : {}),
        timeoutMs: 60_000,
      });
      commands.push(tscRes);

      if (tscRes.status !== 'COMPLETED') {
        finalStatus = tscRes.status;
        errorMsg = tscRes.error ?? 'TypeScript compilation failed';
      } else {
        // 3. Run automated Vitest suite
        const testRes = await executionService.runCommand({
          command: 'vitest',
          args: ['run'],
          cwd: tempDir,
          allowedRoot: tempDir,
          agentId: 'isolated_project_runner',
          ...(runId ? { runId } : {}),
          ...(taskId ? { taskId } : {}),
          ...(signal ? { signal } : {}),
          timeoutMs: 60_000,
        });
        commands.push(testRes);

        finalStatus = testRes.status;
        if (testRes.status !== 'COMPLETED') {
          errorMsg = testRes.error ?? 'Isolated test execution failed';
        }
      }
    }
  } finally {
    const cleanup = executionService.cleanupTempWorkspace(tempDir, executionId);
    const afterTreeHash =
      fsGateway && originalWorkspaceRoot
        ? fsGateway.computeWorkspaceTreeHash(originalWorkspaceRoot)
        : undefined;
    const integrityVerified =
      beforeTreeHash !== undefined && afterTreeHash !== undefined
        ? beforeTreeHash === afterTreeHash
        : true;

    return {
      execution_id: executionId,
      temp_dir: tempDir,
      status: finalStatus,
      installed_dependencies: installedDependencies,
      commands,
      cleanup_verified: cleanup.verifiedAbsent,
      workspace_integrity_verified: integrityVerified,
      ...(beforeTreeHash ? { before_tree_hash: beforeTreeHash } : {}),
      ...(afterTreeHash ? { after_tree_hash: afterTreeHash } : {}),
      ...(errorMsg ? { error: errorMsg } : {}),
    };
  }
}
