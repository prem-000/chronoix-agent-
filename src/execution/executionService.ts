import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { AuditLogger } from '../audit/auditLogger.js';
import {
  buildSafeCliEnv,
  redactCliSensitiveText,
} from '../llm/providers/opencodeCli.provider.js';
import { createId, nowRuntimeTimestamp } from '../utils/runtime.js';

export type ExecutionStatus =
  | 'PLANNED'
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED'
  | 'BLOCKED'
  | 'SKIPPED'
  | 'NOT_VERIFIED'
  | 'CANCELLED';

export interface CommandExecutionRequest {
  command: string;
  args?: string[];
  cwd: string;
  allowedRoot: string;
  agentId?: string;
  runId?: string;
  taskId?: string;
  stepId?: string;
  traceId?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
  extraAllowedRoots?: string[];
}

export interface CommandExecutionResult {
  execution_id: string;
  command: string;
  args: string[];
  cwd: string;
  status: ExecutionStatus;
  exit_code: number | null;
  signal: NodeJS.Signals | null;
  duration_ms: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  error?: string;
}

const DEFAULT_ALLOWED_COMMANDS = new Set([
  'npm',
  'npx',
  'node',
  'tsc',
  'vitest',
  'git',
  'python',
  'python3',
  'py',
  'pip',
  'pytest',
]);
const GITHUB_HTTPS_CLONE_RE = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?$/;
const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;

export class ExecutionSecurityError extends Error {
  readonly code: 'forbidden_path' | 'forbidden_command' | 'invalid_input';

  constructor(
    code: 'forbidden_path' | 'forbidden_command' | 'invalid_input',
    message: string,
  ) {
    super(message);
    this.name = 'ExecutionSecurityError';
    this.code = code;
  }
}

function isSubPath(target: string, root: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function resolveContainedPath(
  targetPath: string,
  allowedRoot: string,
  extraAllowedRoots: string[] = [],
): string {
  if (!targetPath || targetPath.includes('\0')) {
    throw new ExecutionSecurityError('invalid_input', 'Path contains invalid characters');
  }
  const canonicalRoot = fs.realpathSync(path.resolve(allowedRoot));
  const candidate = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(canonicalRoot, targetPath);

  const roots = [
    canonicalRoot,
    ...extraAllowedRoots.map((r) => fs.realpathSync(path.resolve(r))),
  ];

  // Check lexical containment first
  if (!roots.some((r) => isSubPath(candidate, r))) {
    throw new ExecutionSecurityError(
      'forbidden_path',
      `Path "${targetPath}" is outside authorized root "${allowedRoot}"`,
    );
  }

  // Verify realpath for existing paths (or nearest existing ancestor) to block symlink escapes
  let probe = candidate;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (fs.existsSync(probe)) {
    const realProbe = fs.realpathSync(probe);
    if (!roots.some((r) => isSubPath(realProbe, r))) {
      throw new ExecutionSecurityError(
        'forbidden_path',
        `Path "${targetPath}" escapes authorized root via symlink`,
      );
    }
  }

  return candidate;
}

/**
 * Resolves npm/npx/node/tsc/vitest safely without shell: true.
 * On Windows, resolves npm.cmd / npx.cmd to node.exe + npm-cli.js / npx-cli.js
 * or local node_modules binaries so no cmd.exe shell interpolation occurs.
 */
export function resolveSafeCommand(
  command: string,
  args: string[],
  cwd: string,
  options: {
    platform?: NodeJS.Platform;
    nodeExecPath?: string;
    allowedRoot?: string;
    extraAllowedRoots?: string[];
  } = {},
): { command: string; args: string[] } {
  const base = path.basename(command).toLowerCase().replace(/\.(exe|cmd|bat)$/i, '');

  // Allow venv-installed CLI entrypoints strictly inside allowedRoot/.venv/(Scripts|bin)
  if (
    options.allowedRoot &&
    (command.includes('\\') || command.includes('/'))
  ) {
    const venvScripts = path.join(options.allowedRoot, 'repo', '.venv', 'Scripts');
    const venvBin = path.join(options.allowedRoot, 'repo', '.venv', 'bin');
    const rootVenvScripts = path.join(options.allowedRoot, '.venv', 'Scripts');
    const rootVenvBin = path.join(options.allowedRoot, '.venv', 'bin');
    const candidate = path.resolve(command);
    if (
      [venvScripts, venvBin, rootVenvScripts, rootVenvBin].some((vdir) =>
        isSubPath(candidate, path.resolve(vdir)),
      )
    ) {
      const contained = resolveContainedPath(candidate, options.allowedRoot);
      return { command: contained, args };
    }
  }

  if (!DEFAULT_ALLOWED_COMMANDS.has(base)) {
    throw new ExecutionSecurityError(
      'forbidden_command',
      `Command "${command}" is not in the execution allow-list`,
    );
  }

  for (const arg of args) {
    if (arg.includes('\0')) {
      throw new ExecutionSecurityError('invalid_input', 'Command argument contains null byte');
    }
  }

  if (base === 'git') {
    const sub = (args[0] ?? '').toLowerCase();
    if (sub === 'clone') {
      const positionalArgs = args
        .slice(1)
        .filter((a, idx, arr) => !a.startsWith('-') && arr[idx - 1] !== '--depth');
      const cloneUrl = args.find(
        (a) =>
          a.startsWith('http://') ||
          a.startsWith('https://') ||
          a.startsWith('ssh://') ||
          a.startsWith('file://') ||
          a.includes('://'),
      );
      const targetUrl = cloneUrl ?? positionalArgs[0] ?? '';
      const isLocalAuthorized =
        Boolean(options.extraAllowedRoots?.length) &&
        !targetUrl.includes('://') &&
        options.extraAllowedRoots!.some((r) => isSubPath(path.resolve(targetUrl), path.resolve(r)));
      if (!GITHUB_HTTPS_CLONE_RE.test(targetUrl) && !isLocalAuthorized) {
        throw new ExecutionSecurityError(
          'forbidden_command',
          `git clone only permits HTTPS GitHub repository URLs (got "${targetUrl}")`,
        );
      }
    }
  }

  // Allow venv-local python/pip/pytest executables strictly inside allowedRoot
  if (
    options.allowedRoot &&
    (command.includes('\\') || command.includes('/')) &&
    ['python', 'python3', 'pip', 'pytest'].includes(base)
  ) {
    const containedExe = resolveContainedPath(command, options.allowedRoot);
    return { command: containedExe, args };
  }

  const nodeExec = options.nodeExecPath ?? process.execPath;
  const platform = options.platform ?? process.platform;

  if (base === 'node') {
    return { command: nodeExec, args };
  }

  if (base === 'tsc') {
    const localTsc = path.join(cwd, 'node_modules', 'typescript', 'bin', 'tsc');
    if (fs.existsSync(localTsc)) {
      return { command: nodeExec, args: [localTsc, ...args] };
    }
  }

  if (base === 'vitest') {
    const localVitest = path.join(cwd, 'node_modules', 'vitest', 'vitest.mjs');
    if (fs.existsSync(localVitest)) {
      return { command: nodeExec, args: [localVitest, ...args] };
    }
  }

  if (platform === 'win32' && (base === 'npm' || base === 'npx')) {
    const nodeDir = path.dirname(nodeExec);
    const cliFile = base === 'npm' ? 'npm-cli.js' : 'npx-cli.js';
    const candidates = [
      path.join(nodeDir, 'node_modules', 'npm', 'bin', cliFile),
      path.join(nodeDir, '..', 'node_modules', 'npm', 'bin', cliFile),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) {
        return { command: nodeExec, args: [c, ...args] };
      }
    }
    const cmdShim = path.join(nodeDir, `${base}.cmd`);
    if (fs.existsSync(cmdShim)) {
      const content = fs.readFileSync(cmdShim, 'utf8');
      const match = /"(?:%dp0%|%~dp0)[\\/]([^"]+\.js)"/i.exec(content);
      if (match?.[1]) {
        const resolved = path.resolve(nodeDir, match[1]);
        if (fs.existsSync(resolved)) {
          return { command: nodeExec, args: [resolved, ...args] };
        }
      }
    }
    throw new ExecutionSecurityError(
      'forbidden_command',
      `Unable to resolve safe Node entrypoint for "${command}" on Windows without shell`,
    );
  }

  return { command, args };
}

export class ExecutionService {
  private readonly db: Database.Database | undefined;
  private readonly audit: AuditLogger | undefined;
  private readonly tmpRoot: string;
  private readonly timezone: string;

  constructor(deps: {
    db?: Database.Database;
    audit?: AuditLogger;
    tmpRoot?: string;
    timezone?: string;
  } = {}) {
    this.db = deps.db;
    this.audit = deps.audit;
    this.tmpRoot = path.resolve(deps.tmpRoot ?? path.join(os.tmpdir(), 'chronix-tmp'));
    this.timezone = deps.timezone || 'UTC';
  }

  getTempRoot(): string {
    return this.tmpRoot;
  }

  createTempWorkspace(prefix = 'task'): { execution_id: string; tempDir: string } {
    const executionId = createId('exec');
    fs.mkdirSync(this.tmpRoot, { recursive: true });
    const tempDir = path.join(this.tmpRoot, `${prefix}-${executionId}`);
    fs.mkdirSync(tempDir, { recursive: true });
    this.recordAudit('execution_engine', 'fs.list', tempDir, 'allowed', {
      execution_id: executionId,
      operation: 'create_temp_workspace',
    });
    return { execution_id: executionId, tempDir: fs.realpathSync(tempDir) };
  }

  cleanupTempWorkspace(tempDir: string, executionId: string): {
    removed: boolean;
    verifiedAbsent: boolean;
  } {
    const canonicalTmpRoot = fs.existsSync(this.tmpRoot)
      ? fs.realpathSync(this.tmpRoot)
      : path.resolve(this.tmpRoot);
    const resolvedTarget = path.resolve(tempDir);

    if (!isSubPath(resolvedTarget, canonicalTmpRoot) || resolvedTarget === canonicalTmpRoot) {
      this.recordAudit('execution_engine', 'fs.access_denied', tempDir, 'denied', {
        execution_id: executionId,
        reason: 'cleanup_outside_tmp_root',
      });
      throw new ExecutionSecurityError(
        'forbidden_path',
        `Refusing to clean up path outside temporary root: ${tempDir}`,
      );
    }

    if (fs.existsSync(resolvedTarget)) {
      fs.rmSync(resolvedTarget, { recursive: true, force: true });
    }
    const verifiedAbsent = !fs.existsSync(resolvedTarget);
    this.recordAudit('execution_engine', 'fs.list', resolvedTarget, 'allowed', {
      execution_id: executionId,
      operation: 'cleanup_temp_workspace',
      verified_absent: verifiedAbsent,
    });
    return { removed: true, verifiedAbsent };
  }

  createFile(
    allowedRoot: string,
    relPath: string,
    content: string,
    extraAllowedRoots: string[] = [],
  ): { execution_id: string; filePath: string } {
    const executionId = createId('exec');
    const resolved = resolveContainedPath(relPath, allowedRoot, extraAllowedRoots);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, content, 'utf8');
    this.recordAudit('execution_engine', 'fs.read', resolved, 'allowed', {
      execution_id: executionId,
      operation: 'create_file',
    });
    return { execution_id: executionId, filePath: resolved };
  }

  readFile(
    allowedRoot: string,
    relPath: string,
    extraAllowedRoots: string[] = [],
  ): { execution_id: string; filePath: string; content: string } {
    const executionId = createId('exec');
    const resolved = resolveContainedPath(relPath, allowedRoot, extraAllowedRoots);
    const content = fs.readFileSync(resolved, 'utf8');
    this.recordAudit('execution_engine', 'fs.read', resolved, 'allowed', {
      execution_id: executionId,
      operation: 'read_file',
    });
    return { execution_id: executionId, filePath: resolved, content };
  }

  editFile(
    allowedRoot: string,
    relPath: string,
    updater: (current: string) => string,
    extraAllowedRoots: string[] = [],
  ): { execution_id: string; filePath: string } {
    const executionId = createId('exec');
    const resolved = resolveContainedPath(relPath, allowedRoot, extraAllowedRoots);
    const current = fs.readFileSync(resolved, 'utf8');
    fs.writeFileSync(resolved, updater(current), 'utf8');
    this.recordAudit('execution_engine', 'fs.read', resolved, 'allowed', {
      execution_id: executionId,
      operation: 'edit_file',
    });
    return { execution_id: executionId, filePath: resolved };
  }

  deleteFile(
    allowedRoot: string,
    relPath: string,
    extraAllowedRoots: string[] = [],
  ): { execution_id: string; filePath: string } {
    const executionId = createId('exec');
    const resolved = resolveContainedPath(relPath, allowedRoot, extraAllowedRoots);
    if (fs.existsSync(resolved)) {
      fs.rmSync(resolved, { force: true });
    }
    this.recordAudit('execution_engine', 'fs.read', resolved, 'allowed', {
      execution_id: executionId,
      operation: 'delete_file',
    });
    return { execution_id: executionId, filePath: resolved };
  }

  async runCommand(req: CommandExecutionRequest): Promise<CommandExecutionResult> {
    const executionId = createId('exec');
    const started = Date.now();
    const args = req.args ?? [];
    const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxOutputBytes = req.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    const agentId = req.agentId ?? 'execution_engine';

    let safeCwd: string;
    let resolvedCmd: { command: string; args: string[] };
    try {
      safeCwd = resolveContainedPath(req.cwd, req.allowedRoot, req.extraAllowedRoots);
      resolvedCmd = resolveSafeCommand(req.command, args, safeCwd, {
        allowedRoot: req.allowedRoot,
        ...(req.extraAllowedRoots ? { extraAllowedRoots: req.extraAllowedRoots } : {}),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.recordAudit(agentId, 'fs.access_denied', `${req.command} ${args.join(' ')}`, 'denied', {
        execution_id: executionId,
        error: msg,
      });
      throw err;
    }

    const displayCmd = `${req.command} ${args.join(' ')}`.trim();

    return new Promise<CommandExecutionResult>((resolve) => {
      let stdout = '';
      let stderr = '';
      let truncated = false;
      let settled = false;
      let timedOut = false;
      let cancelled = false;

      const appendLimited = (current: string, chunk: Buffer | string): string => {
        const text = redactCliSensitiveText(chunk.toString());
        if (Buffer.byteLength(current, 'utf8') >= maxOutputBytes) {
          truncated = true;
          return current;
        }
        const combined = current + text;
        if (Buffer.byteLength(combined, 'utf8') > maxOutputBytes) {
          truncated = true;
          return combined.slice(0, maxOutputBytes);
        }
        return combined;
      };

      const proc = spawn(resolvedCmd.command, resolvedCmd.args, {
        cwd: safeCwd,
        env: buildSafeCliEnv(),
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const timer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        try {
          proc.kill('SIGTERM');
        } catch {}
        setTimeout(() => {
          try {
            proc.kill('SIGKILL');
          } catch {}
        }, 500).unref();
      }, timeoutMs);

      const onAbort = () => {
        if (settled) return;
        cancelled = true;
        try {
          proc.kill('SIGTERM');
        } catch {}
      };
      req.signal?.addEventListener('abort', onAbort, { once: true });

      proc.stdout?.on('data', (chunk: Buffer | string) => {
        stdout = appendLimited(stdout, chunk);
      });
      proc.stderr?.on('data', (chunk: Buffer | string) => {
        stderr = appendLimited(stderr, chunk);
      });

      const finish = (
        status: ExecutionStatus,
        exitCode: number | null,
        signal: NodeJS.Signals | null,
        errorMsg?: string,
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        req.signal?.removeEventListener('abort', onAbort);

        const durationMs = Date.now() - started;
        const result: CommandExecutionResult = {
          execution_id: executionId,
          command: displayCmd,
          args,
          cwd: safeCwd,
          status,
          exit_code: exitCode,
          signal,
          duration_ms: durationMs,
          stdout: redactCliSensitiveText(stdout),
          stderr: redactCliSensitiveText(stderr),
          truncated,
          ...(errorMsg ? { error: redactCliSensitiveText(errorMsg) } : {}),
        };

        this.persistExecutionRecord(req, result);
        this.recordAudit(
          agentId,
          'fs.list',
          displayCmd,
          status === 'COMPLETED' ? 'allowed' : 'error',
          {
            execution_id: executionId,
            status,
            exit_code: exitCode,
            duration_ms: durationMs,
          },
        );
        resolve(result);
      };

      proc.on('error', (err) => {
        finish('FAILED', null, null, err.message);
      });

      proc.on('close', (code, signal) => {
        if (cancelled) {
          finish('CANCELLED', code, signal, 'Command execution cancelled');
          return;
        }
        if (timedOut) {
          finish('FAILED', code, signal, `Command timed out after ${timeoutMs}ms`);
          return;
        }
        if (code === 0) {
          finish('COMPLETED', 0, signal);
          return;
        }
        const combined = `${stderr}\n${stdout}`;
        const baseCmd = path.basename(req.command).toLowerCase();
        const isNetworkCommand = /^(npm|pip|git)(?:\.exe|\.cmd)?$/.test(baseCmd) || args.includes('pip');
        if (isNetworkCommand && /ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ECONNREFUSED|Could not resolve host/i.test(combined)) {
          finish('BLOCKED', code, signal, `Command blocked by network/registry failure (exit ${code ?? 'null'})`);
          return;
        }
        finish('FAILED', code, signal, `Command failed with exit code ${code ?? 'null'}`);
      });
    });
  }

  private persistExecutionRecord(
    req: CommandExecutionRequest,
    res: CommandExecutionResult,
  ): void {
    if (!this.db) return;
    try {
      const now = nowRuntimeTimestamp(this.timezone).utc;
      this.db
        .prepare(
          `INSERT INTO execution_records (
            execution_id, run_id, task_id, step_id, agent_id, command, cwd, status,
            exit_code, duration_ms, stdout_excerpt, stderr_excerpt, metadata_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          res.execution_id,
          req.runId ?? null,
          req.taskId ?? null,
          req.stepId ?? null,
          req.agentId ?? 'execution_engine',
          res.command,
          res.cwd,
          res.status,
          res.exit_code,
          res.duration_ms,
          res.stdout.slice(0, 2000),
          res.stderr.slice(0, 2000),
          JSON.stringify({ truncated: res.truncated, ...(res.error ? { error: res.error } : {}) }),
          now,
        );
    } catch {
      // Non-fatal if DB table not migrated in an in-memory unit test
    }
  }

  private recordAudit(
    actorId: string,
    action: 'fs.read' | 'fs.list' | 'fs.access_denied',
    target: string,
    outcome: 'allowed' | 'denied' | 'error',
    details: Record<string, unknown>,
  ): void {
    if (!this.audit) return;
    try {
      this.audit.append({
        trace_id: String(details.execution_id ?? createId('task')),
        actor: { type: 'agent', id: actorId },
        action,
        target,
        outcome,
        details,
      });
    } catch {}
  }
}
