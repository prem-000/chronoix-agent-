import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { DEFAULT_API_PORT } from '../../config.js';

export type AppEnvironment = 'development' | 'test' | 'staging' | 'production';

const envSchema = z.object({
  APP_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
  CHRONIX_PORT_API: z.coerce.number().int().min(1).max(65535).default(DEFAULT_API_PORT),
  CHRONIX_DATA_DIR: z.string().min(1).optional(),
  CHRONIX_SESSION_SECRET: z.string().min(16).optional(),
  CHRONIX_ENCRYPTION_KEY: z.string().min(16).optional(),
  CHRONIX_ENCRYPTION_KEY_VERSION: z.string().min(1).default('v1'),
  CHRONIX_LOCAL_AGENT_TOKEN: z.string().min(16).optional(),
  DATABASE_URL: z.string().optional(),
  REDIS_URL: z.string().optional(),
  DEFAULT_TIMEZONE: z.string().min(1).default('UTC'),
  WORKER_CONCURRENCY: z.coerce
    .number()
    .int()
    .min(1)
    .max(128)
    .default(Math.max(4, Math.min(32, os.cpus().length * 2))),
  MAX_RUN_DURATION_MS: z.coerce.number().int().min(1000).default(120_000),
  MAX_REQUEST_BODY_BYTES: z.coerce.number().int().min(1024).default(1024 * 1024),
  MAX_INDEXING_FILES: z.coerce.number().int().min(10).default(5000),
});

export interface ValidatedEnvConfig {
  appEnv: AppEnvironment;
  host: '127.0.0.1';
  port: number;
  dataDir: string;
  dbPath: string;
  sessionSecret: string;
  encryptionKey: string;
  encryptionKeyVersion: string;
  localAgentToken: string;
  databaseUrl?: string;
  redisUrl?: string;
  timezone: string;
  workerConcurrency: number;
  maxRunDurationMs: number;
  maxRequestBodyBytes: number;
  maxIndexingFiles: number;
}

export function validateEnvConfig(
  rawEnv: Record<string, string | undefined> = process.env,
  overrides: Partial<ValidatedEnvConfig> = {},
): ValidatedEnvConfig {
  const parsed = envSchema.parse(rawEnv);
  const appEnv = overrides.appEnv ?? parsed.APP_ENV;

  if (appEnv === 'production') {
    if (!parsed.CHRONIX_SESSION_SECRET && !overrides.sessionSecret) {
      throw new Error('CHRONIX_SESSION_SECRET is required in production');
    }
    if (!parsed.CHRONIX_ENCRYPTION_KEY && !overrides.encryptionKey) {
      throw new Error('CHRONIX_ENCRYPTION_KEY is required in production');
    }
  }

  const dataDir =
    overrides.dataDir ??
    parsed.CHRONIX_DATA_DIR ??
    path.join(os.homedir(), '.chronix');

  const sessionSecret =
    overrides.sessionSecret ??
    parsed.CHRONIX_SESSION_SECRET ??
    crypto.randomBytes(32).toString('hex');

  // Distinct default keys per cryptographic purpose (never reuse sessionSecret)
  const encryptionKey =
    overrides.encryptionKey ??
    parsed.CHRONIX_ENCRYPTION_KEY ??
    crypto.createHash('sha256').update(`enc:${sessionSecret}`).digest('hex');

  const localAgentToken =
    overrides.localAgentToken ??
    parsed.CHRONIX_LOCAL_AGENT_TOKEN ??
    crypto.createHash('sha256').update(`agent:${sessionSecret}`).digest('hex');

  return {
    appEnv,
    host: '127.0.0.1',
    port: overrides.port ?? parsed.CHRONIX_PORT_API,
    dataDir,
    dbPath: overrides.dbPath ?? path.join(dataDir, 'chronix.db'),
    sessionSecret,
    encryptionKey,
    encryptionKeyVersion:
      overrides.encryptionKeyVersion ?? parsed.CHRONIX_ENCRYPTION_KEY_VERSION,
    localAgentToken,
    ...(parsed.DATABASE_URL ? { databaseUrl: parsed.DATABASE_URL } : {}),
    ...(parsed.REDIS_URL ? { redisUrl: parsed.REDIS_URL } : {}),
    timezone: overrides.timezone ?? parsed.DEFAULT_TIMEZONE,
    workerConcurrency: overrides.workerConcurrency ?? parsed.WORKER_CONCURRENCY,
    maxRunDurationMs: overrides.maxRunDurationMs ?? parsed.MAX_RUN_DURATION_MS,
    maxRequestBodyBytes:
      overrides.maxRequestBodyBytes ?? parsed.MAX_REQUEST_BODY_BYTES,
    maxIndexingFiles: overrides.maxIndexingFiles ?? parsed.MAX_INDEXING_FILES,
  };
}
