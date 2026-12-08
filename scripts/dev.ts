import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { DEFAULT_API_PORT, DEFAULT_WEB_PORT } from '../src/config.js';

export interface ConflictingProcess {
  pid: number;
  name?: string;
}

/**
 * Loads key=value pairs from a .env file without overriding variables already
 * present in the target environment object.
 */
export function loadDotEnv(
  envFilePath: string,
  targetEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...targetEnv };
  if (!fs.existsSync(envFilePath)) {
    return merged;
  }

  const content = fs.readFileSync(envFilePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    const normalized = trimmed.startsWith('export ')
      ? trimmed.slice('export '.length).trim()
      : trimmed;
    const eqIndex = normalized.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }

    const key = normalized.slice(0, eqIndex).trim();
    if (!key || Object.prototype.hasOwnProperty.call(targetEnv, key)) {
      continue;
    }

    let value = normalized.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    merged[key] = value;
  }

  return merged;
}

export function parsePort(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  if (!/^\d+$/.test(raw.trim())) {
    throw new Error(`Invalid ${name}="${raw}". Expected an integer between 1 and 65535.`);
  }
  const parsed = Number.parseInt(raw.trim(), 10);
  if (parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid ${name}="${raw}". Port must be between 1 and 65535.`);
  }
  return parsed;
}

async function isAddressInUse(host: string, port: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        resolve(true);
        return;
      }
      if (
        err.code === 'EADDRNOTAVAIL' ||
        err.code === 'EAFNOSUPPORT' ||
        err.code === 'EINVAL'
      ) {
        resolve(false);
        return;
      }
      reject(err);
    });
    server.once('listening', () => {
      server.close(() => resolve(false));
    });
    server.listen({ host, port, exclusive: true });
  });
}

export async function isPortOccupied(port: number): Promise<boolean> {
  const [v4Busy, v6Busy] = await Promise.all([
    isAddressInUse('127.0.0.1', port),
    isAddressInUse('::1', port),
  ]);
  return v4Busy || v6Busy;
}

export function findConflictingProcesses(port: number): ConflictingProcess[] {
  const results = new Map<number, ConflictingProcess>();

  if (process.platform === 'win32') {
    try {
      const output = execFileSync('netstat', ['-ano', '-p', 'tcp'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const portSuffix = `:${port}`;
      for (const line of output.split(/\r?\n/)) {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 5) continue;
        const localAddress = parts[1] ?? '';
        const state = parts[3] ?? '';
        const pidStr = parts[4] ?? '';
        if (state.toUpperCase() !== 'LISTENING' || !localAddress.endsWith(portSuffix)) {
          continue;
        }
        const pid = Number.parseInt(pidStr, 10);
        if (Number.isFinite(pid) && pid > 0 && !results.has(pid)) {
          let name: string | undefined;
          try {
            const taskCsv = execFileSync(
              'tasklist',
              ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'],
              { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
            ).trim();
            const match = /^"([^"]+)"/.exec(taskCsv);
            if (match?.[1] && !match[1].startsWith('INFO:')) {
              name = match[1];
            }
          } catch {
            // Best-effort process name lookup
          }
          results.set(pid, name ? { pid, name } : { pid });
        }
      }
    } catch {
      // Best-effort conflict lookup
    }
    return [...results.values()];
  }

  try {
    const output = execFileSync(
      'lsof',
      [`-iTCP:${port}`, '-sTCP:LISTEN', '-n', '-P', '-Fpc'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    );
    let currentPid: number | undefined;
    for (const line of output.split(/\r?\n/)) {
      if (line.startsWith('p')) {
        currentPid = Number.parseInt(line.slice(1), 10);
        if (Number.isFinite(currentPid) && currentPid > 0 && !results.has(currentPid)) {
          results.set(currentPid, { pid: currentPid });
        }
      } else if (line.startsWith('c') && currentPid !== undefined) {
        const existing = results.get(currentPid);
        if (existing) {
          existing.name = line.slice(1);
        }
      }
    }
  } catch {
    // Best-effort conflict lookup
  }

  return [...results.values()];
}

export function formatPortConflictError(
  port: number,
  serviceName: string,
  processes: ConflictingProcess[],
): string {
  const processSummary =
    processes.length > 0
      ? processes
          .map((p) => (p.name ? `${p.name} (PID ${p.pid})` : `PID ${p.pid}`))
          .join(', ')
      : 'unknown process (insufficient permissions or transient listener)';

  return [
    `Error: Port ${port} is already in use (required by ${serviceName}).`,
    `Conflicting process: ${processSummary}`,
    `Chronoix did not terminate this process automatically and will not silently switch ports.`,
    `Stop the conflicting process or free port ${port}, then run \`npm run dev\` again.`,
  ].join('\n');
}

async function waitForHttpReady(
  url: string,
  child: ChildProcess,
  serviceName: string,
  timeoutMs = 90_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `${serviceName} exited prematurely (code=${child.exitCode}, signal=${child.signalCode}).`,
      );
    }
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (res.ok) {
        return;
      }
    } catch {
      // Service still starting
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`Timed out waiting for ${serviceName} at ${url}`);
}

function forwardOutput(
  stream: NodeJS.ReadableStream | null,
  prefix: string,
  writer: NodeJS.WriteStream,
  shouldSuppress?: (line: string) => boolean,
): void {
  if (!stream) return;
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim() || shouldSuppress?.(line)) {
        continue;
      }
      writer.write(`[${prefix}] ${line}\n`);
    }
  });
  stream.on('end', () => {
    if (buffer.trim() && !shouldSuppress?.(buffer)) {
      writer.write(`[${prefix}] ${buffer}\n`);
    }
  });
}

async function main(): Promise<void> {
  const rootDir = process.cwd();
  const env = loadDotEnv(path.join(rootDir, '.env'), process.env);

  const webPort = parsePort(
    env.CHRONIX_PORT_WEB ?? env.PORT,
    DEFAULT_WEB_PORT,
    'CHRONIX_PORT_WEB',
  );
  const apiPort = parsePort(
    env.CHRONIX_PORT_API,
    DEFAULT_API_PORT,
    'CHRONIX_PORT_API',
  );

  if (webPort === apiPort) {
    console.error(
      `Error: Frontend port (${webPort}) and API port (CHRONIX_PORT_API=${apiPort}) cannot be the same.\n` +
        `Chronoix runs the dashboard and API as separate services. Set CHRONIX_PORT_API to a separate port (e.g. ${DEFAULT_API_PORT}).`,
    );
    process.exit(1);
  }

  for (const [port, serviceName] of [
    [webPort, 'Chronoix dashboard'],
    [apiPort, 'Chronoix API server'],
  ] as const) {
    if (await isPortOccupied(port)) {
      const processes = findConflictingProcesses(port);
      console.error(formatPortConflictError(port, serviceName, processes));
      process.exit(1);
    }
  }

  const tsxCli = path.join(rootDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const dashboardDir = path.join(rootDir, 'apps', 'dashboard');
  const nextBin = path.join(dashboardDir, 'node_modules', 'next', 'dist', 'bin', 'next');

  if (!fs.existsSync(tsxCli)) {
    console.error(`Error: tsx CLI not found at ${tsxCli}. Run \`npm install\` first.`);
    process.exit(1);
  }
  if (!fs.existsSync(nextBin)) {
    console.error(
      `Error: Next.js CLI not found at ${nextBin}. Run \`npm install\` in apps/dashboard first.`,
    );
    process.exit(1);
  }

  const sharedSecret =
    env.CHRONIX_SESSION_SECRET || crypto.randomBytes(32).toString('hex');

  const childEnv: NodeJS.ProcessEnv = {
    ...env,
    CHRONIX_PORT_WEB: String(webPort),
    CHRONIX_PORT_API: String(apiPort),
    CHRONIX_API_URL: `http://127.0.0.1:${apiPort}`,
    CHRONIX_SESSION_SECRET: sharedSecret,
    CHRONIX_DEFAULT_WORKSPACE: env.CHRONIX_DEFAULT_WORKSPACE || rootDir,
  };

  const lockDir = path.join(rootDir, '.chronix-local');
  const lockFile = path.join(lockDir, 'dev.lock');
  fs.mkdirSync(lockDir, { recursive: true });
  if (fs.existsSync(lockFile)) {
    try {
      const existingPid = Number.parseInt(fs.readFileSync(lockFile, 'utf8').trim(), 10);
      if (Number.isFinite(existingPid) && existingPid > 0 && existingPid !== process.pid) {
        try {
          process.kill(existingPid, 0);
          console.error(
            `Error: Another Chronoix dev launcher (PID ${existingPid}) is already running and owns ${dashboardDir}\\.next.`,
          );
          process.exit(1);
        } catch {
          // Stale lockfile from dead process; safe to overwrite
        }
      }
    } catch {
      // Ignore unreadable stale lockfile
    }
  }
  fs.writeFileSync(lockFile, String(process.pid), 'utf8');

  const children: ChildProcess[] = [];
  let shuttingDown = false;

  const shutdown = (exitCode: number): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      if (fs.existsSync(lockFile) && fs.readFileSync(lockFile, 'utf8').trim() === String(process.pid)) {
        fs.unlinkSync(lockFile);
      }
    } catch {
      // ignore lockfile cleanup error
    }
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
      }
    }
    setTimeout(() => {
      for (const child of children) {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGKILL');
        }
      }
      process.exit(exitCode);
    }, 1500).unref();
  };

  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));

  // Run API runtime stably without automatic restarts during active executions.
  // Set CHRONIX_API_WATCH=true only when explicit API hot-reload is desired.
  const apiArgs =
    env.CHRONIX_API_WATCH === 'true'
      ? [
          tsxCli,
          'watch',
          '--ignore',
          '.chronix-local/**',
          '--ignore',
          'apps/dashboard/**',
          'src/index.ts',
        ]
      : [tsxCli, 'src/index.ts'];

  const apiChild = spawn(process.execPath, apiArgs, {
    cwd: rootDir,
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(apiChild);

  forwardOutput(apiChild.stdout, 'api', process.stdout);
  forwardOutput(apiChild.stderr, 'api', process.stderr);

  const webChild = spawn(
    process.execPath,
    [nextBin, 'dev', '-p', String(webPort), '-H', '127.0.0.1'],
    {
      cwd: dashboardDir,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  children.push(webChild);

  forwardOutput(webChild.stdout, 'web', process.stdout, (line) =>
    line.includes('http://127.0.0.1:') && line.includes('Local:'),
  );
  forwardOutput(webChild.stderr, 'web', process.stderr);

  const onUnexpectedExit = (name: string) => (code: number | null, signal: NodeJS.Signals | null) => {
    if (shuttingDown) return;
    console.error(
      `Error: ${name} stopped unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'null'}).`,
    );
    shutdown(code && code !== 0 ? code : 1);
  };

  apiChild.on('exit', onUnexpectedExit('Chronoix API server'));
  webChild.on('exit', onUnexpectedExit('Chronoix dashboard'));

  try {
    await Promise.all([
      waitForHttpReady(
        `http://127.0.0.1:${apiPort}/v1/health`,
        apiChild,
        'Chronoix API server',
      ),
      waitForHttpReady(
        `http://127.0.0.1:${webPort}/`,
        webChild,
        'Chronoix dashboard',
      ),
    ]);
  } catch (err) {
    console.error(
      `Failed to start Chronoix development server: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    shutdown(1);
    return;
  }

  console.log('');
  console.log('Chronoix development server started');
  console.log(`Local: http://localhost:${webPort}`);
  console.log('Status: Ready');
}

const isMain =
  typeof process !== 'undefined' &&
  Boolean(process.argv[1]) &&
  import.meta.url
    .toLowerCase()
    .endsWith(path.resolve(process.argv[1]!).replace(/\\/g, '/').toLowerCase());

if (isMain) {
  main().catch((err) => {
    console.error(
      `Chronoix dev launcher error: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  });
}
