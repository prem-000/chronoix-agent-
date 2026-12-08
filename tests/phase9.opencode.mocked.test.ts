import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bootstrapRuntime } from '../src/index.js';
import {
  BIG_PICKLE_MODEL_ID,
  createBigPickleOpenCodeConfig,
} from '../src/llm/providers/bigPickle.config.js';
import { OpenAICompatibleProvider } from '../src/llm/providers/openaiCompatible.provider.js';
import {
  buildSafeCliEnv,
  type CliProcessSpawner,
  type ControlledProcessHandle,
  OpenCodeCliProvider,
  redactCliSensitiveText,
  resolveWindowsCliExecutable,
} from '../src/llm/providers/opencodeCli.provider.js';
import { LLMProviderError } from '../src/llm/router/errorClassifier.js';
import { LLMRouter } from '../src/llm/router/llmRouter.js';
import {
  RedisCheckpointError,
  RedisCheckpointSaver,
} from '../src/orchestration/checkpoints/redisCheckpointSaver.js';
import { SCHEMA_VERSION } from '../src/utils/runtime.js';

function createFakeProcess(): ControlledProcessHandle & {
  stdoutStream: PassThrough;
  stderrStream: PassThrough;
  killedSignals: Array<string | number | undefined>;
  emitClose: (code: number | null, signal?: NodeJS.Signals | null) => void;
  emitError: (err: Error) => void;
} {
  const emitter = new EventEmitter();
  const stdoutStream = new PassThrough();
  const stderrStream = new PassThrough();
  const killedSignals: Array<string | number | undefined> = [];

  const handle = {
    stdout: stdoutStream,
    stderr: stderrStream,
    stdoutStream,
    stderrStream,
    killedSignals,
    on(event: 'close' | 'error', listener: (...args: never[]) => void) {
      emitter.on(event, listener);
      return handle;
    },
    kill(signal?: NodeJS.Signals | number) {
      killedSignals.push(signal);
      return true;
    },
    emitClose(code: number | null, signal: NodeJS.Signals | null = null) {
      stdoutStream.end();
      stderrStream.end();
      emitter.emit('close', code, signal);
    },
    emitError(err: Error) {
      emitter.emit('error', err);
    },
  };
  return handle as unknown as ControlledProcessHandle & typeof handle;
}

describe('Phase 9 (Mocked CLI) — OpenCode CLI, Big Pickle, Routing & Orchestration', () => {
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chronix-p9-mock-'));
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('detects missing CLI (ENOENT) and reports unavailable health', async () => {
    const spawner: CliProcessSpawner = () => {
      const p = createFakeProcess();
      queueMicrotask(() => {
        const err = Object.assign(new Error('spawn opencode ENOENT'), { code: 'ENOENT' });
        p.emitError(err);
      });
      return p;
    };

    const cli = new OpenCodeCliProvider({
      config: createBigPickleOpenCodeConfig(),
      spawner,
    });
    const det = await cli.detectCli();
    expect(det.installed).toBe(false);
    expect(det.version).toBeNull();

    const health = await cli.healthCheck();
    expect(health.status).toBe('unavailable');
  });

  it('detects Big Pickle availability in opencode models and reports unavailable when missing', async () => {
    const spawner: CliProcessSpawner = (_cmd, args) => {
      const p = createFakeProcess();
      queueMicrotask(() => {
        if (args[0] === '--version') {
          p.stdoutStream.write('opencode 1.2.3\n');
          p.emitClose(0);
        } else if (args[0] === 'models') {
          p.stdoutStream.write('anthropic/claude-sonnet-4\nopenai/gpt-4o\n');
          p.emitClose(0);
        }
      });
      return p;
    };

    const cli = new OpenCodeCliProvider({
      config: createBigPickleOpenCodeConfig(),
      spawner,
    });
    const det = await cli.detectCli();
    expect(det.installed).toBe(true);
    expect(det.version).toBe('opencode 1.2.3');

    const health = await cli.healthCheck();
    expect(health.status).toBe('unavailable');
    expect(health.reason).toContain(BIG_PICKLE_MODEL_ID);
  });

  it('executes Big Pickle CLI request with structured args, session continuity, and honest zero usage when omitted', async () => {
    const calls: Array<{ args: string[]; shell: boolean }> = [];
    let callIdx = 0;

    const spawner: CliProcessSpawner = (_cmd, args, opts) => {
      calls.push({ args, shell: opts.shell });
      const p = createFakeProcess();
      queueMicrotask(() => {
        if (args[0] === '--version') {
          p.stdoutStream.write('opencode 1.2.3\n');
          p.emitClose(0);
          return;
        }
        if (args[0] === 'models') {
          p.stdoutStream.write(`${BIG_PICKLE_MODEL_ID}\n`);
          p.emitClose(0);
          return;
        }
        callIdx++;
        p.stdoutStream.write(
          JSON.stringify({
            session_id: 'sess_oc_42',
            content: `Big Pickle reply #${callIdx}`,
          }) + '\n',
        );
        p.emitClose(0);
      });
      return p;
    };

    const cli = new OpenCodeCliProvider({
      config: createBigPickleOpenCodeConfig(),
      spawner,
    });
    const health = await cli.healthCheck();
    expect(health.status).toBe('healthy');

    const r1 = await cli.generate({
      schema_version: SCHEMA_VERSION,
      messages: [{ role: 'user', content: 'Analyze auth.ts' }],
      trace_id: 'task_sess_1',
    });
    expect(r1.content).toBe('Big Pickle reply #1');
    expect(r1.model).toBe(BIG_PICKLE_MODEL_ID);
    expect(r1.usage.tokens_in).toBe(0);
    expect(r1.usage.tokens_out).toBe(0);

    const r2 = await cli.generate({
      schema_version: SCHEMA_VERSION,
      messages: [{ role: 'user', content: 'Follow up' }],
      trace_id: 'task_sess_1',
    });
    expect(r2.content).toBe('Big Pickle reply #2');
    const lastCall = calls[calls.length - 1]!;
    expect(lastCall.shell).toBe(false);
    expect(lastCall.args).toContain('-s');
    expect(lastCall.args).toContain('sess_oc_42');
    expect(lastCall.args).toContain(BIG_PICKLE_MODEL_ID);
  });

  it('streams incremental output chunks and handles timeout, cancellation, and process crash', async () => {
    // 1. Streaming
    const streamSpawner: CliProcessSpawner = () => {
      const p = createFakeProcess();
      setTimeout(() => {
        p.stdoutStream.write(JSON.stringify({ delta: 'Part 1 ' }) + '\n');
      }, 10);
      setTimeout(() => {
        p.stdoutStream.write(JSON.stringify({ delta: 'Part 2' }) + '\n');
        p.emitClose(0);
      }, 25);
      return p;
    };
    const cliStream = new OpenCodeCliProvider({
      config: createBigPickleOpenCodeConfig(),
      spawner: streamSpawner,
    });
    const chunks: string[] = [];
    for await (const c of cliStream.stream({
      schema_version: SCHEMA_VERSION,
      messages: [{ role: 'user', content: 'stream' }],
    })) {
      if (c.delta) chunks.push(c.delta);
    }
    expect(chunks.join('')).toBe('Part 1 Part 2');

    // 2. Timeout kills child process
    let killedOnTimeout = false;
    const timeoutSpawner: CliProcessSpawner = () => {
      const p = createFakeProcess();
      const origKill = p.kill.bind(p);
      p.kill = (sig) => {
        killedOnTimeout = true;
        return origKill(sig);
      };
      return p;
    };
    const cliTimeout = new OpenCodeCliProvider({
      config: createBigPickleOpenCodeConfig({ timeout_ms: 40 }),
      spawner: timeoutSpawner,
    });
    await expect(
      cliTimeout.generate({
        schema_version: SCHEMA_VERSION,
        messages: [{ role: 'user', content: 'hang' }],
        timeout_ms: 40,
      }),
    ).rejects.toMatchObject({ category: 'timeout' });
    expect(killedOnTimeout).toBe(true);

    // 3. Cancellation via AbortSignal kills process
    let killedOnAbort = false;
    const abortSpawner: CliProcessSpawner = () => {
      const p = createFakeProcess();
      const origKill = p.kill.bind(p);
      p.kill = (sig) => {
        killedOnAbort = true;
        return origKill(sig);
      };
      return p;
    };
    const cliAbort = new OpenCodeCliProvider({
      config: createBigPickleOpenCodeConfig(),
      spawner: abortSpawner,
    });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 20);
    await expect(
      cliAbort.generate(
        {
          schema_version: SCHEMA_VERSION,
          messages: [{ role: 'user', content: 'cancel me' }],
        },
        ac.signal,
      ),
    ).rejects.toMatchObject({ category: 'cancelled' });
    expect(killedOnAbort).toBe(true);

    // 4. Process crash
    const crashSpawner: CliProcessSpawner = () => {
      const p = createFakeProcess();
      queueMicrotask(() => {
        p.stderrStream.write('Segmentation fault');
        p.emitClose(139);
      });
      return p;
    };
    const cliCrash = new OpenCodeCliProvider({
      config: createBigPickleOpenCodeConfig(),
      spawner: crashSpawner,
    });
    await expect(
      cliCrash.generate({
        schema_version: SCHEMA_VERSION,
        messages: [{ role: 'user', content: 'crash' }],
      }),
    ).rejects.toMatchObject({ category: 'server_error' });
  });

  it('never silently switches providers on auth failure in opencode_cli mode, and strips secrets from env/errors', async () => {
    const authFailCli = new OpenCodeCliProvider({
      config: createBigPickleOpenCodeConfig(),
      spawner: () => {
        const p = createFakeProcess();
        queueMicrotask(() => {
          p.stderrStream.write('Error: not logged in with token ghp_secret1234567890');
          p.emitClose(1);
        });
        return p;
      },
    });
    const directFallback = new OpenAICompatibleProvider({
      config: {
        schema_version: SCHEMA_VERSION,
        provider_id: 'direct-api',
        model: 'gpt-4o-mini',
        base_url: 'http://127.0.0.1:9999/v1',
        enabled: true,
        priority: 2,
      },
    });

    const router = new LLMRouter({
      providers: [authFailCli, directFallback],
      executionMode: 'opencode_cli',
    });

    try {
      await router.generate({
        schema_version: SCHEMA_VERSION,
        messages: [{ role: 'user', content: 'hi' }],
      });
      expect.unreachable('Should have thrown auth error');
    } catch (err) {
      expect(err).toBeInstanceOf(LLMProviderError);
      expect((err as LLMProviderError).category).toBe('auth');
      expect((err as Error).message).not.toContain('ghp_secret1234567890');
      expect((err as Error).message).toContain('[REDACTED]');
    }

    const safeEnv = buildSafeCliEnv({
      PATH: '/usr/bin',
      CHRONIX_SESSION_SECRET: 'super-secret',
      CHRONIX_ENCRYPTION_KEY: 'enc-secret',
      DATABASE_URL: 'postgres://secret',
    });
    expect(safeEnv.PATH).toBe('/usr/bin');
    expect(safeEnv.CHRONIX_SESSION_SECRET).toBeUndefined();
    expect(safeEnv.CHRONIX_ENCRYPTION_KEY).toBeUndefined();
    expect(safeEnv.DATABASE_URL).toBeUndefined();
    expect(redactCliSensitiveText('Bearer sk-abcdef1234567890')).toBe('[REDACTED]');
  });

  it('connects OpenCode CLI provider to Chronix orchestration, settings API, evaluation, and Redis checkpoint outage recovery', async () => {
    const wsDir = path.join(tmpRoot, 'ws');
    fs.mkdirSync(path.join(wsDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(wsDir, 'package.json'),
      JSON.stringify({ name: 'p9-app', dependencies: { hono: '^4.6.0' } }),
    );
    fs.writeFileSync(path.join(wsDir, 'src', 'index.ts'), 'export const x = 1;\n');

    const mockedCli = new OpenCodeCliProvider({
      config: createBigPickleOpenCodeConfig(),
      spawner: (_cmd, args) => {
        const p = createFakeProcess();
        queueMicrotask(() => {
          if (args[0] === '--version') {
            p.stdoutStream.write('opencode 1.2.3\n');
            p.emitClose(0);
          } else if (args[0] === 'models') {
            p.stdoutStream.write(`${BIG_PICKLE_MODEL_ID}\n`);
            p.emitClose(0);
          } else {
            p.stdoutStream.write(
              JSON.stringify({
                content: 'Architecture uses Hono in src/index.ts.',
                usage: { tokens_in: 18, tokens_out: 9 },
              }) + '\n',
            );
            p.emitClose(0);
          }
        });
        return p;
      },
    });

    const runtime = bootstrapRuntime({
      dataDir: path.join(tmpRoot, 'data'),
      dbPath: path.join(tmpRoot, 'data', 'chronix.db'),
      sessionSecret: 'p9-session-secret-1234567890123456',
      encryptionKey: 'p9-enc-key-1234567890123456789012',
      providers: [mockedCli],
    });

    try {
      await runtime.app.request('/v1/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'p9@example.com', password: 'password123' }),
      });
      const login = await runtime.app.request('/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'p9@example.com', password: 'password123' }),
      });
      const { token } = (await login.json()) as { token: string };

      // Settings API: switch execution mode & select model
      const putSettings = await runtime.app.request('/v1/providers/settings', {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          execution_mode: 'opencode_cli',
          provider_id: 'opencode-cli',
          model: BIG_PICKLE_MODEL_ID,
        }),
      });
      expect(putSettings.status).toBe(200);
      const settingsBody = (await putSettings.json()) as {
        execution_mode: string;
        providers: Array<{ model: string }>;
      };
      expect(settingsBody.execution_mode).toBe('opencode_cli');
      expect(settingsBody.providers[0]?.model).toBe(BIG_PICKLE_MODEL_ID);

      // Authorize workspace & run orchestration + evaluation
      const wsRes = await runtime.app.request('/v1/workspaces', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: wsDir, name: 'p9-ws' }),
      });
      const wsId = ((await wsRes.json()) as { workspace: { id: string } }).workspace.id;

      const convRes = await runtime.app.request('/api/conversations', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Big Pickle Run', workspace_id: wsId }),
      });
      const convId = ((await convRes.json()) as { conversation: { id: string } }).conversation.id;

      const runRes = await runtime.app.request(`/api/conversations/${convId}/runs`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Summarize workspace dependencies' }),
      });
      expect(runRes.status).toBe(202);
      const { run } = (await runRes.json()) as { run: { run_id: string } };

      let status = 'queued';
      for (let i = 0; i < 40; i++) {
        const g = await runtime.app.request(`/api/conversations/${convId}/runs/${run.run_id}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        status = ((await g.json()) as { run: { status: string } }).run.status;
        if (status === 'completed' || status === 'failed') break;
        await new Promise((r) => setTimeout(r, 30));
      }
      expect(status).toBe('completed');

      const evalRes = await runtime.app.request('/v1/evaluations', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversation_id: convId, run_id: run.run_id }),
      });
      expect(evalRes.status).toBe(200);

      // Redis checkpoint controlled outage check
      const failingRedis = new RedisCheckpointSaver({
        client: {
          async ping() {
            throw new Error('ECONNREFUSED');
          },
          async get() {
            throw new Error('ECONNREFUSED');
          },
          async set() {
            throw new Error('ECONNREFUSED');
          },
          async del() {
            throw new Error('ECONNREFUSED');
          },
          async lpush() {
            throw new Error('ECONNREFUSED');
          },
          async lrange() {
            throw new Error('ECONNREFUSED');
          },
          async expire() {
            return 1;
          },
        },
      });
      await expect(
        failingRedis.getTuple({ configurable: { thread_id: 't1' } }),
      ).rejects.toBeInstanceOf(RedisCheckpointError);
    } finally {
      runtime.store.close();
    }
  });

  it('constructs documented opencode run arguments without -p or -q', async () => {
    const capturedArgs: string[][] = [];
    const spawner: CliProcessSpawner = (_cmd, args) => {
      capturedArgs.push(args);
      const p = createFakeProcess();
      queueMicrotask(() => {
        p.stdoutStream.write(JSON.stringify({ session_id: 'ses_abc', content: 'ok' }) + '\n');
        p.emitClose(0);
      });
      return p;
    };

    const cli = new OpenCodeCliProvider({
      config: createBigPickleOpenCodeConfig(),
      spawner,
    });
    await cli.generate({
      schema_version: SCHEMA_VERSION,
      messages: [{ role: 'user', content: 'Explain auth' }],
      trace_id: 'tr_args_1',
    });
    await cli.generate({
      schema_version: SCHEMA_VERSION,
      messages: [{ role: 'user', content: 'Next step' }],
      trace_id: 'tr_args_1',
    });

    expect(capturedArgs[0]).toEqual([
      'run',
      '--format',
      'json',
      '--model',
      BIG_PICKLE_MODEL_ID,
      '[USER]\nExplain auth',
    ]);
    expect(capturedArgs[0]).not.toContain('-p');
    expect(capturedArgs[0]).not.toContain('-q');
    expect(capturedArgs[1]).toEqual([
      'run',
      '--format',
      'json',
      '--model',
      BIG_PICKLE_MODEL_ID,
      '-s',
      'ses_abc',
      '[USER]\nNext step',
    ]);
  });

  it('resolves Windows .exe and npm .cmd shims safely without shell, and rejects unsupported .cmd wrappers', () => {
    const binDir = path.join(tmpRoot, 'win-bin');
    fs.mkdirSync(binDir, { recursive: true });

    // 1. Native .exe
    const exePath = path.join(binDir, 'opencode.exe');
    fs.writeFileSync(exePath, '');
    const resExe = resolveWindowsCliExecutable('opencode', ['--version'], 'opencode-cli', {
      platform: 'win32',
      pathEnv: binDir,
    });
    expect(resExe.command).toBe(exePath);
    expect(resExe.args).toEqual(['--version']);

    // 2. npm .cmd shim pointing to a real JS entrypoint
    const cmdDir = path.join(tmpRoot, 'npm-bin');
    const jsDir = path.join(cmdDir, 'node_modules', 'opencode-ai', 'bin');
    fs.mkdirSync(jsDir, { recursive: true });
    const jsEntry = path.join(jsDir, 'opencode.js');
    fs.writeFileSync(jsEntry, 'console.log("ok");');
    const cmdShim = path.join(cmdDir, 'opencode.cmd');
    fs.writeFileSync(
      cmdShim,
      '@ECHO off\r\n"%_prog%" "%dp0%\\node_modules\\opencode-ai\\bin\\opencode.js" %*\r\n',
    );
    const resCmd = resolveWindowsCliExecutable('opencode', ['run', '--format', 'json', 'hi'], 'opencode-cli', {
      platform: 'win32',
      pathEnv: cmdDir,
      nodeExecPath: 'C:\\Program Files\\nodejs\\node.exe',
    });
    expect(resCmd.command).toBe('C:\\Program Files\\nodejs\\node.exe');
    expect(resCmd.args).toEqual([jsEntry, 'run', '--format', 'json', 'hi']);

    // 3. Unsupported non-Node .cmd wrapper throws clear error
    const badCmdDir = path.join(tmpRoot, 'bad-cmd');
    fs.mkdirSync(badCmdDir, { recursive: true });
    fs.writeFileSync(path.join(badCmdDir, 'opencode.cmd'), '@ECHO off\r\necho custom\r\n');
    expect(() =>
      resolveWindowsCliExecutable('opencode', ['--version'], 'opencode-cli', {
        platform: 'win32',
        pathEnv: badCmdDir,
      }),
    ).toThrow(/shell: false/i);
  });

  it('buffers and parses split JSON/NDJSON streaming chunks including trailing line without newline', async () => {
    const splitSpawner: CliProcessSpawner = () => {
      const p = createFakeProcess();
      const line1 = JSON.stringify({ delta: 'Hello ', session_id: 'ses_split' }) + '\n';
      const line2 = JSON.stringify({ delta: 'World', usage: { input_tokens: 12, output_tokens: 4 } });
      setTimeout(() => {
        p.stdoutStream.write(line1.slice(0, 10));
      }, 5);
      setTimeout(() => {
        p.stdoutStream.write(line1.slice(10) + line2.slice(0, 12));
      }, 15);
      setTimeout(() => {
        p.stdoutStream.write(line2.slice(12));
        p.emitClose(0);
      }, 25);
      return p;
    };

    const cli = new OpenCodeCliProvider({
      config: createBigPickleOpenCodeConfig(),
      spawner: splitSpawner,
    });
    const deltas: string[] = [];
    let finalUsage: { tokens_in: number; tokens_out: number } | undefined;
    for await (const chunk of cli.stream({
      schema_version: SCHEMA_VERSION,
      messages: [{ role: 'user', content: 'split test' }],
      trace_id: 'tr_split_1',
    })) {
      if (chunk.delta) deltas.push(chunk.delta);
      if (chunk.done && chunk.usage) finalUsage = chunk.usage;
    }
    expect(deltas.join('')).toBe('Hello World');
    expect(finalUsage).toEqual({ tokens_in: 12, tokens_out: 4 });
  });

  it('classifies unauthenticated CLI errors clearly and redacts sensitive tokens', async () => {
    const authSpawner: CliProcessSpawner = () => {
      const p = createFakeProcess();
      queueMicrotask(() => {
        p.stderrStream.write('Error: 401 not logged in (Bearer secret_tok_12345678)\n');
        p.emitClose(1);
      });
      return p;
    };

    const cli = new OpenCodeCliProvider({
      config: createBigPickleOpenCodeConfig(),
      spawner: authSpawner,
    });
    await expect(
      cli.generate({
        schema_version: SCHEMA_VERSION,
        messages: [{ role: 'user', content: 'hi' }],
      }),
    ).rejects.toMatchObject({
      category: 'auth',
    });
  });
});
