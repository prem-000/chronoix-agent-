import crypto from 'node:crypto';
import path from 'node:path';
import os from 'node:os';

export const DEFAULT_WEB_PORT = 3000;
export const DEFAULT_API_PORT = 3001;

export interface RuntimeConfig {
  host: '127.0.0.1';
  port: number;
  dataDir: string;
  dbPath: string;
  sessionSecret: string;
  timezone: string;
  maxFileSizeBytes: number;
  maxDirDepth: number;
}

export function loadConfig(overrides: Partial<RuntimeConfig> = {}): RuntimeConfig {
  const dataDir =
    overrides.dataDir ??
    process.env.CHRONIX_DATA_DIR ??
    path.join(os.homedir(), '.chronix');

  const portEnv = process.env.CHRONIX_PORT_API;
  const parsedPort = portEnv ? Number.parseInt(portEnv, 10) : DEFAULT_API_PORT;

  return {
    // Always bind to loopback only (SECURITY_AND_PRIVACY.md T11)
    host: '127.0.0.1',
    port: overrides.port ?? (Number.isFinite(parsedPort) ? parsedPort : DEFAULT_API_PORT),
    dataDir,
    dbPath: overrides.dbPath ?? path.join(dataDir, 'chronix.db'),
    sessionSecret:
      overrides.sessionSecret ??
      process.env.CHRONIX_SESSION_SECRET ??
      crypto.randomBytes(32).toString('hex'),
    timezone:
      overrides.timezone ??
      process.env.DEFAULT_TIMEZONE ??
      (Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'),
    maxFileSizeBytes: overrides.maxFileSizeBytes ?? 2 * 1024 * 1024, // 2 MiB
    maxDirDepth: overrides.maxDirDepth ?? 32,
  };
}
