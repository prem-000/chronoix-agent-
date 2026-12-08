import crypto from 'node:crypto';
import pg, { type PoolConfig } from 'pg';

const { Pool } = pg;

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface PostgresQueryRunner {
  query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<QueryResult<T>>;
  transaction<T>(fn: (tx: PostgresQueryRunner) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function createPostgresPoolAdapter(
  connectionString: string,
  options: Partial<PoolConfig> = {},
): PostgresQueryRunner {
  const pool = new Pool({
    connectionString,
    max: options.max ?? 10,
    idleTimeoutMillis: options.idleTimeoutMillis ?? 30_000,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? 5_000,
    statement_timeout: options.statement_timeout ?? 15_000,
    ...options,
  });

  return {
    async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
      const res = await pool.query(sql, params);
      return {
        rows: res.rows as T[],
        rowCount: res.rowCount ?? res.rows.length,
      };
    },
    async transaction<T>(fn: (tx: PostgresQueryRunner) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const txRunner: PostgresQueryRunner = {
          async query<R = Record<string, unknown>>(sql: string, params: unknown[] = []) {
            const res = await client.query(sql, params);
            return {
              rows: res.rows as R[],
              rowCount: res.rowCount ?? res.rows.length,
            };
          },
          async transaction<R>(inner: (t: PostgresQueryRunner) => Promise<R>) {
            return inner(txRunner);
          },
          async close() {},
        };
        const out = await fn(txRunner);
        await client.query('COMMIT');
        return out;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
}

export interface PostgresMigration {
  version: number;
  statements: string[];
}

export const POSTGRES_MIGRATIONS: PostgresMigration[] = [
  {
    version: 1,
    statements: [
      `CREATE TABLE IF NOT EXISTS users (
        user_id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user',
        permissions_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        workspace_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_pg_conv_owner ON conversations(owner_id, updated_at)`,
      `CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        seq INTEGER NOT NULL,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        owner_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        content TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_pg_msg_conv ON messages(conversation_id, seq)`,
      `CREATE TABLE IF NOT EXISTS runs (
        run_id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        owner_id TEXT NOT NULL,
        workspace_id TEXT,
        plan_id TEXT,
        status TEXT NOT NULL,
        user_request TEXT NOT NULL,
        error TEXT,
        state_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_pg_runs_owner ON runs(owner_id, created_at)`,
      `CREATE TABLE IF NOT EXISTS run_events (
        seq INTEGER NOT NULL,
        event_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        owner_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        event_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_pg_events_run ON run_events(run_id, seq)`,
      `CREATE TABLE IF NOT EXISTS research_reports (
        report_id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
        run_id TEXT REFERENCES runs(run_id) ON DELETE SET NULL,
        query TEXT NOT NULL,
        searched_at TEXT NOT NULL,
        report_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_pg_research_owner ON research_reports(owner_id, created_at)`,
      `CREATE TABLE IF NOT EXISTS evaluation_reports (
        evaluation_id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
        run_id TEXT REFERENCES runs(run_id) ON DELETE SET NULL,
        dataset_version TEXT NOT NULL,
        algorithm_version TEXT NOT NULL,
        passed BOOLEAN NOT NULL,
        report_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_pg_eval_owner ON evaluation_reports(owner_id, created_at)`,
    ],
  },
];

export function computeMigrationChecksum(statements: string[]): string {
  return crypto
    .createHash('sha256')
    .update(statements.join('\n;\n'))
    .digest('hex');
}

export async function runPostgresMigrations(
  db: PostgresQueryRunner,
): Promise<{ applied: number[] }> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL
    )
  `);

  const existing = await db.query<{ version: number; checksum: string }>(
    'SELECT version, checksum FROM schema_migrations ORDER BY version ASC',
  );
  const byVersion = new Map(existing.rows.map((r) => [r.version, r.checksum]));
  const newlyApplied: number[] = [];

  for (const mig of POSTGRES_MIGRATIONS) {
    const checksum = computeMigrationChecksum(mig.statements);
    const prevChecksum = byVersion.get(mig.version);
    if (prevChecksum !== undefined) {
      if (prevChecksum !== checksum) {
        throw new Error(
          `Migration v${mig.version} checksum mismatch! Expected ${prevChecksum}, got ${checksum}`,
        );
      }
      continue;
    }

    await db.transaction(async (tx) => {
      for (const stmt of mig.statements) {
        await tx.query(stmt);
      }
      await tx.query(
        'INSERT INTO schema_migrations (version, checksum, applied_at) VALUES ($1, $2, $3)',
        [mig.version, checksum, new Date().toISOString()],
      );
    });
    newlyApplied.push(mig.version);
  }

  return { applied: newlyApplied };
}
