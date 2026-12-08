import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { LLMRequest, LLMResponse, ModelConfig } from '../../types/contracts.js';
import { SCHEMA_VERSION } from '../../utils/runtime.js';
import { LLMProviderError } from '../router/errorClassifier.js';
import { BIG_PICKLE_MODEL_ID } from './bigPickle.config.js';
import type {
  LLMProvider,
  LLMStreamChunk,
  ProviderHealth,
} from './provider.interface.js';

export interface ControlledProcessHandle {
  stdout: NodeJS.ReadableStream | null;
  stderr: NodeJS.ReadableStream | null;
  on(event: 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  on(event: 'error', listener: (err: Error) => void): this;
  kill(signal?: NodeJS.Signals | number): boolean;
}

export type CliProcessSpawner = (
  command: string,
  args: string[],
  options: {
    cwd?: string;
    env: NodeJS.ProcessEnv;
    shell: false;
  },
) => ControlledProcessHandle;

export interface OpenCodeCliDetection {
  installed: boolean;
  version: string | null;
  binary: string;
  error?: string;
}

export interface OpenCodeCliOptions {
  config: ModelConfig;
  binaryPath?: string;
  cwd?: string;
  spawner?: CliProcessSpawner;
  sessionMap?: Map<string, string>;
}

const SENSITIVE_ENV_KEYS = new Set([
  'CHRONIX_SESSION_SECRET',
  'CHRONIX_ENCRYPTION_KEY',
  'CHRONIX_LOCAL_AGENT_TOKEN',
  'DATABASE_URL',
  'REDIS_URL',
  'OPENAI_COMPAT_API_KEY',
  'OPENCODE_API_KEY',
  'GITHUB_TOKEN',
]);

const SECRET_REDACT_RE =
  /(ghp_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|sk-[A-Za-z0-9]{10,}|Bearer\s+[A-Za-z0-9._-]{8,})/gi;

export function redactCliSensitiveText(text: string): string {
  return text.replace(SECRET_REDACT_RE, '[REDACTED]');
}

export function buildSafeCliEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(source)) {
    if (SENSITIVE_ENV_KEYS.has(k) || /(secret|password|private_key)/i.test(k)) {
      continue;
    }
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

export function resolveWindowsCliExecutable(
  binaryPath: string,
  args: string[],
  providerId: string,
  options: { platform?: NodeJS.Platform; pathEnv?: string; nodeExecPath?: string } = {},
): { command: string; args: string[] } {
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') {
    return { command: binaryPath, args };
  }

  let resolved: string | null = null;
  const hasSep = binaryPath.includes('\\') || binaryPath.includes('/');
  const hasExt = /\.(exe|cmd|bat)$/i.test(binaryPath);

  if (hasSep) {
    if (fs.existsSync(binaryPath)) {
      resolved = binaryPath;
    } else if (!hasExt) {
      for (const ext of ['.exe', '.cmd', '.bat']) {
        if (fs.existsSync(`${binaryPath}${ext}`)) {
          resolved = `${binaryPath}${ext}`;
          break;
        }
      }
    }
  } else {
    const pathEnv = options.pathEnv ?? process.env.PATH ?? '';
    const dirs = pathEnv.split(path.delimiter).filter(Boolean);
    const candidates = hasExt ? [binaryPath] : [`${binaryPath}.exe`, `${binaryPath}.cmd`, `${binaryPath}.bat`];
    for (const extCandidate of candidates) {
      for (const dir of dirs) {
        const full = path.join(dir, extCandidate);
        if (fs.existsSync(full)) {
          resolved = full;
          break;
        }
      }
      if (resolved) break;
    }
  }

  if (!resolved) {
    return { command: binaryPath, args };
  }

  if (/\.exe$/i.test(resolved)) {
    return { command: resolved, args };
  }

  if (/\.(cmd|bat)$/i.test(resolved)) {
    try {
      const content = fs.readFileSync(resolved, 'utf8');
      const shimDir = path.dirname(resolved);
      const match = /"(?:%dp0%|%~dp0)[\\/]([^"]+\.(?:exe|js|mjs|cjs))"/i.exec(content);
      if (match?.[1]) {
        const entryTarget = path.resolve(shimDir, match[1]);
        if (fs.existsSync(entryTarget)) {
          if (/\.exe$/i.test(entryTarget)) {
            return {
              command: entryTarget,
              args,
            };
          }
          return {
            command: options.nodeExecPath ?? process.execPath,
            args: [entryTarget, ...args],
          };
        }
      }
    } catch {
      // Fall through to explicit unsupported-wrapper error
    }
    throw new LLMProviderError(
      'unknown',
      providerId,
      `Windows wrapper "${resolved}" cannot be executed safely with shell: false. Install native opencode.exe (e.g. via Scoop) or set OPENCODE_BIN to the .exe binary.`,
    );
  }

  return { command: resolved, args };
}

function defaultSpawner(
  command: string,
  args: string[],
  options: { cwd?: string; env: NodeJS.ProcessEnv; shell: false },
): ControlledProcessHandle {
  return spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  }) as unknown as ControlledProcessHandle;
}

function formatMessagesAsPrompt(request: LLMRequest): string {
  return request.messages
    .map((m) => `[${m.role.toUpperCase()}]\n${m.content}`)
    .join('\n\n');
}

function classifyCliFailure(
  providerId: string,
  stderr: string,
  exitCode: number | null,
  signal: NodeJS.Signals | null,
): LLMProviderError {
  const safeErr = redactCliSensitiveText(stderr.trim());
  const lower = safeErr.toLowerCase();

  if (signal === 'SIGTERM' || signal === 'SIGKILL') {
    return new LLMProviderError('cancelled', providerId, 'OpenCode CLI process was terminated');
  }
  if (/not logged in|unauthorized|authentication|auth|invalid.*key|401|403/.test(lower)) {
    return new LLMProviderError(
      'auth',
      providerId,
      `OpenCode CLI authentication failed: ${safeErr || 'not authenticated'}`,
      401,
    );
  }
  if (/rate.?limit|quota|429|too many requests/.test(lower)) {
    return new LLMProviderError(
      'rate_limit',
      providerId,
      `OpenCode CLI rate/quota limit exceeded: ${safeErr}`,
      429,
    );
  }
  if (/model.*not found|unavailable|unknown model|unsupported model/.test(lower)) {
    return new LLMProviderError(
      'invalid_request',
      providerId,
      `Requested OpenCode model is unavailable: ${safeErr}`,
      400,
    );
  }
  return new LLMProviderError(
    'server_error',
    providerId,
    `OpenCode CLI exited with code ${exitCode ?? 'unknown'}: ${safeErr || 'process error'}`,
  );
}

interface ParsedCliOutput {
  content: string;
  sessionId?: string;
  tokensIn: number;
  tokensOut: number;
  usageAvailable: boolean;
}

function parseOpenCodeJsonOutput(rawStdout: string): ParsedCliOutput {
  const trimmed = rawStdout.trim();
  if (!trimmed) {
    return { content: '', tokensIn: 0, tokensOut: 0, usageAvailable: false };
  }

  // Try single JSON object or NDJSON lines
  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
  let collectedText = '';
  let sessionId: string | undefined;
  let tokensIn = 0;
  let tokensOut = 0;
  let usageAvailable = false;
  let parsedAnyJson = false;

  for (const line of lines) {
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      parsedAnyJson = true;
      if (typeof obj.session_id === 'string') sessionId = obj.session_id;
      if (typeof obj.sessionId === 'string') sessionId = obj.sessionId;
      if (typeof obj.sessionID === 'string') sessionId = obj.sessionID;

      const part =
        obj.part && typeof obj.part === 'object'
          ? (obj.part as Record<string, unknown>)
          : undefined;

      if (typeof obj.content === 'string') collectedText += obj.content;
      else if (typeof obj.text === 'string') collectedText += obj.text;
      else if (typeof obj.delta === 'string') collectedText += obj.delta;
      else if (typeof obj.response === 'string') collectedText += obj.response;
      else if (
        part &&
        (obj.type === 'text' || part.type === 'text') &&
        typeof part.text === 'string'
      ) {
        collectedText += part.text;
      }

      const usage =
        (obj.usage && typeof obj.usage === 'object'
          ? (obj.usage as Record<string, unknown>)
          : undefined) ??
        (part?.tokens && typeof part.tokens === 'object'
          ? (part.tokens as Record<string, unknown>)
          : undefined);
      if (usage) {
        const tin =
          usage.tokens_in ?? usage.input_tokens ?? usage.prompt_tokens ?? usage.input;
        const tout =
          usage.tokens_out ?? usage.output_tokens ?? usage.completion_tokens ?? usage.output;
        if (typeof tin === 'number' && Number.isInteger(tin) && tin >= 0) {
          tokensIn = tin;
          usageAvailable = true;
        }
        if (typeof tout === 'number' && Number.isInteger(tout) && tout >= 0) {
          tokensOut = tout;
          usageAvailable = true;
        }
      }
    } catch {
      // Fallback to raw text when line is plain text
    }
  }

  if (!parsedAnyJson) {
    return {
      content: trimmed,
      tokensIn: 0,
      tokensOut: 0,
      usageAvailable: false,
    };
  }

  return {
    content: collectedText,
    ...(sessionId ? { sessionId } : {}),
    tokensIn,
    tokensOut,
    usageAvailable,
  };
}

export class OpenCodeCliProvider implements LLMProvider {
  readonly id: string;
  readonly config: ModelConfig;
  readonly isCliProvider = true;
  private readonly binaryPath: string;
  private readonly cwd: string | undefined;
  private readonly spawner: CliProcessSpawner;
  private readonly sessions: Map<string, string>;

  constructor(options: OpenCodeCliOptions) {
    this.id = options.config.provider_id;
    this.config = options.config;
    this.binaryPath = options.binaryPath ?? 'opencode';
    this.cwd = options.cwd;
    this.spawner = options.spawner ?? defaultSpawner;
    this.sessions = options.sessionMap ?? new Map<string, string>();
  }

  private runSimpleCommand(
    args: string[],
    timeoutMs = 5000,
    signal?: AbortSignal,
  ): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
    return new Promise((resolve, reject) => {
      let proc: ControlledProcessHandle;
      try {
        const resolved = resolveWindowsCliExecutable(this.binaryPath, args, this.id);
        proc = this.spawner(resolved.command, resolved.args, {
          ...(this.cwd ? { cwd: this.cwd } : {}),
          env: buildSafeCliEnv(),
          shell: false,
        });
      } catch (err) {
        reject(err);
        return;
      }

      let stdout = '';
      let stderr = '';
      let settled = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            proc.kill('SIGTERM');
          } catch {}
          reject(
            new LLMProviderError(
              'timeout',
              this.id,
              `OpenCode CLI command timed out after ${timeoutMs}ms`,
            ),
          );
        }
      }, timeoutMs);

      const onAbort = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          try {
            proc.kill('SIGTERM');
          } catch {}
          reject(new LLMProviderError('cancelled', this.id, 'OpenCode CLI command cancelled'));
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      proc.stdout?.on('data', (chunk: Buffer | string) => {
        stdout += chunk.toString();
      });
      proc.stderr?.on('data', (chunk: Buffer | string) => {
        stderr += chunk.toString();
      });
      proc.on('error', (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
          reject(
            new LLMProviderError(
              'unknown',
              this.id,
              `OpenCode CLI binary "${this.binaryPath}" is not installed or not in PATH`,
            ),
          );
          return;
        }
        reject(new LLMProviderError('server_error', this.id, redactCliSensitiveText(err.message)));
      });
      proc.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve({ stdout, stderr, exitCode: code });
      });
    });
  }

  async detectCli(): Promise<OpenCodeCliDetection> {
    try {
      const res = await this.runSimpleCommand(['--version'], 5000);
      if (res.exitCode !== 0) {
        return {
          installed: false,
          version: null,
          binary: this.binaryPath,
          error: redactCliSensitiveText(res.stderr || `exit ${res.exitCode}`),
        };
      }
      const ver = res.stdout.trim().split(/\r?\n/)[0]?.trim() || null;
      return {
        installed: true,
        version: ver,
        binary: this.binaryPath,
      };
    } catch (err) {
      return {
        installed: false,
        version: null,
        binary: this.binaryPath,
        error: err instanceof Error ? redactCliSensitiveText(err.message) : 'CLI detection failed',
      };
    }
  }

  async listModels(): Promise<string[]> {
    const res = await this.runSimpleCommand(['models'], 8000);
    if (res.exitCode !== 0) {
      throw classifyCliFailure(this.id, res.stderr, res.exitCode, null);
    }
    return res.stdout
      .split(/\r?\n/)
      .map((l) => l.trim().split(/\s+/)[0] ?? '')
      .filter((l) => l.length > 0 && !l.startsWith('#'));
  }

  async checkModelAvailability(modelId = this.config.model || BIG_PICKLE_MODEL_ID): Promise<{
    available: boolean;
    models: string[];
    reason?: string;
  }> {
    try {
      const models = await this.listModels();
      const available = models.includes(modelId);
      return {
        available,
        models,
        ...(available ? {} : { reason: `Model "${modelId}" not found in OpenCode models list` }),
      };
    } catch (err) {
      return {
        available: false,
        models: [],
        reason: err instanceof Error ? redactCliSensitiveText(err.message) : 'Failed to list models',
      };
    }
  }

  async healthCheck(): Promise<ProviderHealth> {
    if (!this.config.enabled) {
      return {
        provider_id: this.id,
        status: 'unavailable',
        reason: 'Provider disabled in configuration',
      };
    }
    const start = Date.now();
    const detected = await this.detectCli();
    if (!detected.installed) {
      return {
        provider_id: this.id,
        status: 'unavailable',
        latency_ms: Date.now() - start,
        reason: detected.error ?? 'OpenCode CLI not installed',
      };
    }
    const modelCheck = await this.checkModelAvailability(this.config.model);
    if (!modelCheck.available) {
      return {
        provider_id: this.id,
        status: 'unavailable',
        latency_ms: Date.now() - start,
        reason: modelCheck.reason ?? `Model ${this.config.model} unavailable`,
      };
    }
    return {
      provider_id: this.id,
      status: 'healthy',
      latency_ms: Date.now() - start,
    };
  }

  private buildRunArgs(request: LLMRequest): string[] {
    const model = request.model || this.config.model || BIG_PICKLE_MODEL_ID;
    const prompt = formatMessagesAsPrompt(request);
    const args = ['run', '--format', 'json', '--model', model];
    const sessionKey = request.trace_id;
    const existingSession = sessionKey ? this.sessions.get(sessionKey) : undefined;
    if (existingSession) {
      args.push('-s', existingSession);
    }
    args.push(prompt);
    return args;
  }

  async generate(request: LLMRequest, signal?: AbortSignal): Promise<LLMResponse> {
    const start = Date.now();
    const timeoutMs = request.timeout_ms ?? this.config.timeout_ms ?? 60_000;
    const args = this.buildRunArgs(request);

    const res = await this.runSimpleCommand(args, timeoutMs, signal);
    if (res.exitCode !== 0) {
      throw classifyCliFailure(this.id, res.stderr, res.exitCode, null);
    }

    const parsed = parseOpenCodeJsonOutput(res.stdout);
    if (request.trace_id && parsed.sessionId) {
      this.sessions.set(request.trace_id, parsed.sessionId);
    }

    return {
      schema_version: SCHEMA_VERSION,
      provider_id: this.id,
      model: request.model || this.config.model,
      content: parsed.content,
      finish_reason: 'stop',
      usage: {
        tokens_in: parsed.tokensIn,
        tokens_out: parsed.tokensOut,
      },
      latency_ms: Date.now() - start,
      attempted_providers: [this.id],
    };
  }

  async *stream(
    request: LLMRequest,
    signal?: AbortSignal,
  ): AsyncIterable<LLMStreamChunk> {
    const timeoutMs = request.timeout_ms ?? this.config.timeout_ms ?? 60_000;
    const modelName = request.model || this.config.model || BIG_PICKLE_MODEL_ID;
    const args = this.buildRunArgs(request);

    const emitter = new EventEmitter();
    const queue: Array<LLMStreamChunk | { error: Error } | { end: true }> = [];
    let notify: (() => void) | null = null;
    const pushItem = (item: LLMStreamChunk | { error: Error } | { end: true }) => {
      queue.push(item);
      if (notify) {
        const fn = notify;
        notify = null;
        fn();
      }
    };

    let proc: ControlledProcessHandle;
    try {
      const resolved = resolveWindowsCliExecutable(this.binaryPath, args, this.id);
      proc = this.spawner(resolved.command, resolved.args, {
        ...(this.cwd ? { cwd: this.cwd } : {}),
        env: buildSafeCliEnv(),
        shell: false,
      });
    } catch (err) {
      if (err instanceof LLMProviderError) {
        throw err;
      }
      throw new LLMProviderError(
        'unknown',
        this.id,
        err instanceof Error ? redactCliSensitiveText(err.message) : 'Failed to spawn OpenCode CLI',
      );
    }

    let stderr = '';
    let stdoutBuffer = '';
    let settled = false;
    let tokensIn = 0;
    let tokensOut = 0;

    const processStdoutLine = (rawLine: string) => {
      const trimmed = rawLine.trim();
      if (!trimmed) return;
      const parsed = parseOpenCodeJsonOutput(trimmed);
      if (request.trace_id && parsed.sessionId) {
        this.sessions.set(request.trace_id, parsed.sessionId);
      }
      if (parsed.usageAvailable) {
        tokensIn = parsed.tokensIn;
        tokensOut = parsed.tokensOut;
      }
      if (parsed.content.length > 0) {
        pushItem({
          delta: parsed.content,
          done: false,
          provider_id: this.id,
          model: modelName,
        });
      }
    };

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          proc.kill('SIGTERM');
        } catch {}
        pushItem({
          error: new LLMProviderError(
            'timeout',
            this.id,
            `OpenCode CLI stream timed out after ${timeoutMs}ms`,
          ),
        });
      }
    }, timeoutMs);

    const onAbort = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        try {
          proc.kill('SIGTERM');
        } catch {}
        pushItem({
          error: new LLMProviderError('cancelled', this.id, 'OpenCode CLI stream cancelled'),
        });
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    proc.stdout?.on('data', (chunk: Buffer | string) => {
      stdoutBuffer += chunk.toString();
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() ?? '';
      for (const line of lines) {
        processStdoutLine(line);
      }
    });

    proc.stderr?.on('data', (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });

    proc.on('error', (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        pushItem({
          error: new LLMProviderError(
            'unknown',
            this.id,
            `OpenCode CLI binary "${this.binaryPath}" is not installed`,
          ),
        });
        return;
      }
      pushItem({
        error: new LLMProviderError('server_error', this.id, redactCliSensitiveText(err.message)),
      });
    });

    proc.on('close', (code, exitSignal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (code !== 0) {
        pushItem({ error: classifyCliFailure(this.id, stderr, code, exitSignal) });
        return;
      }
      if (stdoutBuffer.trim().length > 0) {
        processStdoutLine(stdoutBuffer);
        stdoutBuffer = '';
      }
      pushItem({
        delta: '',
        done: true,
        provider_id: this.id,
        model: modelName,
        ...(tokensIn > 0 || tokensOut > 0
          ? { usage: { tokens_in: tokensIn, tokens_out: tokensOut } }
          : {}),
      });
      pushItem({ end: true });
    });

    void emitter;
    while (true) {
      if (queue.length === 0) {
        await new Promise<void>((resolve) => {
          notify = resolve;
        });
      }
      const next = queue.shift()!;
      if ('end' in next) return;
      if ('error' in next) throw next.error;
      yield next;
    }
  }
}
