# Chronix Phase 7 — Disaster Recovery & Backup/Restore Plan

## 1. Recovery Objectives

| Tier | Target RPO | Target RTO | Storage / Mechanism |
| --- | --- | --- | --- |
| Local Workspace Runtime (SQLite) | `< 24h` (or per-checkpoint backup) | `< 5 min` | `backupSqliteDatabase` (`better-sqlite3` online backup API) + `restoreSqliteDatabase` + `verifySqliteIntegrity` |
| Hosted Control Plane (PostgreSQL) | `< 5 min` (managed WAL/PITR) | `< 15 min` | Managed PostgreSQL PITR + versioned `POSTGRES_MIGRATIONS` (`schema_migrations` checksum verification) |
| Durable Job Queue & Events | `0` committed jobs lost | `< 2 min` | Lease-based `recoverAbandonedJobs()` re-queues crashed worker jobs (`RETRY_WAIT`) with exponential backoff; `DurableEventStore` replays via `Last-Event-ID` |

---

## 2. Backup & Restore Procedures

### Local SQLite Backup & Verification
1. Take an online consistent backup using `backupSqliteDatabase(db, destinationPath)` (`src/infrastructure/database/backupRestore.ts`).
2. Stop the runtime cleanly (`store.close()`).
3. Restore via `restoreSqliteDatabase(backupPath, targetPath)`.
4. Restart runtime (`bootstrapRuntime`) and verify integrity with `verifySqliteIntegrity(db)` (`PRAGMA integrity_check === 'ok'` and `schema_migrations` count).
5. **Verified in:** `tests/phase7.production.test.ts` and `tests/phase7.verification.test.ts` (7.12 restart persistence test).

### Hosted PostgreSQL Migrations & Rollback
1. Run `runPostgresMigrations(db)` on startup or release job.
2. Checksums (`computeMigrationChecksum`) prevent silent drift of already-applied migrations.
3. All multi-statement writes inside `PostgresQueryRunner.transaction()` execute `BEGIN` … `COMMIT` and automatically issue `ROLLBACK` on error.

---

## 3. Incident Response & Alerting

Operational runbooks for credential compromise, cross-tenant IDOR, DB corruption, stuck worker jobs, key rotation, LLM/GitHub outage, and traffic abuse are maintained in [INCIDENT_RESPONSE.md](file:///c:/Users/ADMIN/python/chronoix/docs/INCIDENT_RESPONSE.md).

### Verified Incident Simulation (Task 7.18)
- Simulated credential compromise logging via `StructuredLogger`: confirmed `ghp_*` and `Bearer *` values are replaced with `[REDACTED]`.
- Verified `AuditLogger.verifyChain()` hash-chain validation.
- Verified `AgentWorker.processNextOnce()` idle polling and `DurableJobQueue` lease recovery.
