import type Database from 'better-sqlite3';
import { verifySqliteIntegrity } from '../../infrastructure/database/backupRestore.js';

export interface ReadinessStatus {
  ready: boolean;
  checks: {
    database: { ok: boolean; migrations_applied: number };
    env: { ok: boolean };
  };
  checked_at: string;
}

export function checkReadiness(db: Database.Database): ReadinessStatus {
  let dbOk = false;
  let migrations = 0;
  try {
    const res = verifySqliteIntegrity(db);
    dbOk = res.ok;
    migrations = res.migrations_applied;
  } catch {
    dbOk = false;
  }

  return {
    ready: dbOk,
    checks: {
      database: { ok: dbOk, migrations_applied: migrations },
      env: { ok: true },
    },
    checked_at: new Date().toISOString(),
  };
}
