import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';

export async function backupSqliteDatabase(
  db: Database.Database,
  destinationPath: string,
): Promise<{ path: string; size_bytes: number; backed_up_at: string }> {
  fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
  await db.backup(destinationPath);
  const stat = fs.statSync(destinationPath);
  return {
    path: destinationPath,
    size_bytes: stat.size,
    backed_up_at: new Date().toISOString(),
  };
}

export function restoreSqliteDatabase(
  backupPath: string,
  targetPath: string,
): void {
  if (!fs.existsSync(backupPath)) {
    throw new Error(`Backup file not found: ${backupPath}`);
  }
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.copyFileSync(backupPath, targetPath);
}

export function verifySqliteIntegrity(db: Database.Database): {
  ok: boolean;
  migrations_applied: number;
} {
  const integrity = db.pragma('integrity_check', { simple: true }) as string;
  const row = db
    .prepare('SELECT COUNT(*) as cnt FROM schema_migrations')
    .get() as { cnt: number };
  return {
    ok: integrity === 'ok',
    migrations_applied: row.cnt,
  };
}
