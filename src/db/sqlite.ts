import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export interface SqliteStore {
  db: Database.Database;
  close(): void;
}

const MIGRATIONS: Array<{ version: number; sql: string }> = [
  {
    version: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        root_path TEXT NOT NULL,
        canonical_root TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL CHECK (status IN ('authorized', 'revoked')),
        tree_hash TEXT NOT NULL,
        authorized_at TEXT NOT NULL,
        revoked_at TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}'
      );

      CREATE INDEX IF NOT EXISTS idx_workspaces_status ON workspaces(status);

      CREATE TABLE IF NOT EXISTS audit_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        schema_version TEXT NOT NULL,
        timestamp_utc TEXT NOT NULL,
        timestamp_local TEXT NOT NULL,
        timezone TEXT NOT NULL,
        trace_id TEXT NOT NULL,
        actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'agent', 'system')),
        actor_id TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK (outcome IN ('allowed', 'denied', 'error')),
        details_json TEXT NOT NULL DEFAULT '{}',
        prev_hash TEXT NOT NULL,
        hash TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_audit_trace_id ON audit_events(trace_id);
      CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_events(action);
      CREATE INDEX IF NOT EXISTS idx_audit_outcome ON audit_events(outcome);

      -- Enforce append-only semantics at the database layer
      CREATE TRIGGER IF NOT EXISTS trg_audit_no_update
      BEFORE UPDATE ON audit_events
      BEGIN
        SELECT RAISE(ABORT, 'audit_events is append-only: updates are forbidden');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_audit_no_delete
      BEFORE DELETE ON audit_events
      BEGIN
        SELECT RAISE(ABORT, 'audit_events is append-only: deletes are forbidden');
      END;

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 2,
    sql: `
      CREATE TABLE IF NOT EXISTS workspace_indexes (
        workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK (status IN ('not_indexed', 'indexing', 'indexed')),
        indexed_at TEXT NOT NULL,
        index_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workspace_chunks (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        file_path TEXT NOT NULL,
        start_line INTEGER NOT NULL,
        end_line INTEGER NOT NULL,
        content_hash TEXT NOT NULL,
        chunk_type TEXT NOT NULL,
        content TEXT NOT NULL,
        tokens_json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_chunks_workspace ON workspace_chunks(workspace_id);
      CREATE INDEX IF NOT EXISTS idx_chunks_file ON workspace_chunks(workspace_id, file_path);

      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_conversations_updated ON conversations(updated_at DESC);

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        seq INTEGER NOT NULL,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        content TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_messages_conv_seq ON messages(conversation_id, seq ASC);
    `,
  },
  {
    version: 3,
    sql: `
      CREATE TABLE IF NOT EXISTS runs (
        run_id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
        plan_id TEXT,
        status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
        user_request TEXT NOT NULL,
        error TEXT,
        state_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_runs_conv ON runs(conversation_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS plans (
        plan_id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
        plan_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_plans_conv ON plans(conversation_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS run_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL UNIQUE,
        run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        event_type TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        event_json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_run_events_run_seq ON run_events(run_id, seq ASC);
    `,
  },
  {
    version: 4,
    sql: `
      CREATE TABLE IF NOT EXISTS github_credentials (
        id TEXT PRIMARY KEY,
        encrypted_token TEXT NOT NULL,
        iv TEXT NOT NULL,
        auth_tag TEXT NOT NULL,
        token_hint TEXT NOT NULL,
        authorized_private_repos_json TEXT NOT NULL DEFAULT '[]',
        connected_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS research_reports (
        report_id TEXT PRIMARY KEY,
        conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
        run_id TEXT REFERENCES runs(run_id) ON DELETE SET NULL,
        query TEXT NOT NULL,
        searched_at TEXT NOT NULL,
        report_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_research_reports_conv ON research_reports(conversation_id, created_at DESC);
    `,
  },
  {
    version: 5,
    sql: `
      CREATE TABLE IF NOT EXISTS diagrams (
        diagram_id TEXT PRIMARY KEY,
        conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
        workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
        diagram_type TEXT NOT NULL,
        source_tree_hash TEXT,
        report_id TEXT,
        renderer_preference TEXT NOT NULL DEFAULT 'react_flow',
        layout_mode TEXT NOT NULL DEFAULT 'LR',
        diagram_json TEXT NOT NULL,
        visual_positions_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_diagrams_conv ON diagrams(conversation_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_diagrams_ws ON diagrams(workspace_id, created_at DESC);
    `,
  },
  {
    version: 6,
    sql: `
      CREATE TABLE IF NOT EXISTS evaluation_reports (
        evaluation_id TEXT PRIMARY KEY,
        conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
        run_id TEXT REFERENCES runs(run_id) ON DELETE SET NULL,
        dataset_version TEXT NOT NULL,
        algorithm_version TEXT NOT NULL,
        passed INTEGER NOT NULL,
        report_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_eval_reports_conv ON evaluation_reports(conversation_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS evaluation_baselines (
        baseline_id TEXT PRIMARY KEY,
        dataset_version TEXT NOT NULL,
        algorithm_version TEXT NOT NULL,
        baseline_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 7,
    sql: `
      CREATE TABLE IF NOT EXISTS users (
        user_id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user',
        permissions_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        rotated_from TEXT,
        revoked_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

      CREATE TABLE IF NOT EXISTS jobs (
        job_id TEXT PRIMARY KEY,
        idempotency_key TEXT UNIQUE,
        tenant_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN (
          'QUEUED','RUNNING','RETRY_WAIT','COMPLETED','FAILED',
          'CANCEL_REQUESTED','CANCELLED','TIMED_OUT','INTERRUPTED'
        )),
        payload_json TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 3,
        worker_id TEXT,
        lease_expires_at TEXT,
        next_run_at TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_jobs_status_next ON jobs(status, next_run_at);
      CREATE INDEX IF NOT EXISTS idx_jobs_tenant ON jobs(tenant_id);

      CREATE TABLE IF NOT EXISTS dead_letter_jobs (
        job_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        error TEXT NOT NULL,
        failed_at TEXT NOT NULL
      );

      ALTER TABLE workspaces ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'local_user';
      ALTER TABLE conversations ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'local_user';
      ALTER TABLE diagrams ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'local_user';
      ALTER TABLE evaluation_reports ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'local_user';
      ALTER TABLE research_reports ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'local_user';
      ALTER TABLE github_credentials ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'local_user';
      ALTER TABLE github_credentials ADD COLUMN key_version TEXT NOT NULL DEFAULT 'v1';

      CREATE INDEX IF NOT EXISTS idx_workspaces_owner ON workspaces(owner_id);
      CREATE INDEX IF NOT EXISTS idx_conversations_owner ON conversations(owner_id);
      CREATE INDEX IF NOT EXISTS idx_diagrams_owner ON diagrams(owner_id);
      CREATE INDEX IF NOT EXISTS idx_eval_owner ON evaluation_reports(owner_id);
      CREATE INDEX IF NOT EXISTS idx_research_owner ON research_reports(owner_id);
    `,
  },
  {
    version: 8,
    sql: `
      CREATE TABLE IF NOT EXISTS learning_records (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL DEFAULT 'local_user',
        concept_key TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_learning_owner_created ON learning_records(owner_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_learning_concept_key ON learning_records(owner_id, concept_key);

      CREATE TABLE IF NOT EXISTS execution_records (
        execution_id TEXT PRIMARY KEY,
        run_id TEXT,
        task_id TEXT,
        step_id TEXT,
        agent_id TEXT NOT NULL,
        command TEXT NOT NULL,
        cwd TEXT NOT NULL,
        status TEXT NOT NULL,
        exit_code INTEGER,
        duration_ms INTEGER NOT NULL,
        stdout_excerpt TEXT NOT NULL DEFAULT '',
        stderr_excerpt TEXT NOT NULL DEFAULT '',
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_execution_run ON execution_records(run_id, created_at ASC);
    `,
  },
];

export function openSqliteStore(dbPath: string): SqliteStore {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('synchronous = NORMAL');

  runMigrations(db);

  return {
    db,
    close() {
      db.close();
    },
  };
}

function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = db
    .prepare('SELECT version FROM schema_migrations')
    .all() as Array<{ version: number }>;
  const applied = new Set(appliedRows.map((r) => r.version));

  const insertMigration = db.prepare(
    'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)',
  );

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) {
      continue;
    }
    const apply = db.transaction(() => {
      db.exec(migration.sql);
      insertMigration.run(migration.version, new Date().toISOString());
    });
    apply();
  }
}
