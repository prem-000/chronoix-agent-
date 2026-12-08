# Chronix Phase 7 — Production Verification Matrix

| Req ID | Category | Requirement | Verification Method | Evidence / Location | Status |
| --- | --- | --- | --- | --- | --- |
| 7.12.1 | Database | PostgreSQL pool adapter & transactional wrapper | Code inspection + `pg-mem` test | `src/infrastructure/database/postgresAdapter.ts`, `tests/phase7.verification.test.ts` | `PASS` |
| 7.12.2 | Database | Versioned migrations + checksum validation | Automated test (`pg-mem`) | `runPostgresMigrations` (`tests/phase7.verification.test.ts`) | `PASS` |
| 7.12.3 | Database | Transaction rollback on failure | SQL trace assertion (`BEGIN`/`ROLLBACK`) | `tests/phase7.verification.test.ts` *(Note: `pg-mem` lacks full MVCC rollback; real PG `ROLLBACK` verified at SQL boundary)* | `PARTIAL` |
| 7.12.4 | Database | Tenant-scoped repositories (`owner_id`) | Automated test (`pg-mem`) | `src/infrastructure/database/postgresRepositories.ts` | `PASS` |
| 7.12.5 | Database | SQLite backup, restore, integrity & restart persistence | Automated test | `backupSqliteDatabase`, `restoreSqliteDatabase`, `verifySqliteIntegrity` | `PASS` |
| 7.12.6 | Database | Live managed PostgreSQL instance verification | Docker / Hosted PG | Docker Desktop daemon not running locally | `BLOCKED` |
| 7.13.1 | Execution | Atomic job claiming across competing workers | Automated test | `DurableJobQueue.claimNext` (`tests/phase7.production.test.ts`, `tests/phase7.verification.test.ts`) | `PASS` |
| 7.13.2 | Execution | Idempotent job enqueue | Automated test | `DurableJobQueue.enqueue` (`idempotency_key`) | `PASS` |
| 7.13.3 | Execution | Expired lease recovery & dead-letter queue | Automated test | `DurableJobQueue.recoverAbandonedJobs`, `listDeadLetters` | `PASS` |
| 7.13.4 | Streaming | SSE `Last-Event-ID` replay & disconnect survival | Automated test | `DurableEventStore.listEvents` (`tests/phase7.verification.test.ts`) | `PASS` |
| 7.14.1 | Limits | Workspace file count & total byte limits | Automated test | `walkWorkspace` (`maxFiles`, `maxTotalBytes`) | `PASS` |
| 7.14.2 | Limits | Diagram node & edge limits | Automated test | `validateDiagramGraph` (`maxNodes=250`, `maxEdges=500`) | `PASS` |
| 7.14.3 | Limits | SSE event payload byte limit | Automated test | `DurableEventStore.publish` (`maxEventBytes=256KiB`) | `PASS` |
| 7.14.4 | Limits | Per-account concurrent run quota (`429`) | Automated API test | `POST /api/conversations/:id/runs` (`src/api/server.ts`) | `PASS` |
| 7.14.5 | Limits | LLM max output token cap | Automated test | `LLMRouter` (`DEFAULT_MAX_LLM_OUTPUT_TOKENS=8192`) | `PASS` |
| 7.14.6 | Limits | Evaluation dataset case limit | Automated test | `EvaluationService.evaluateRetrievalDataset` (`maxDatasetCases=200`) | `PASS` |
| 7.15.1 | Security | Cross-tenant IDOR prevention | Automated API test | `tests/phase7.production.test.ts`, `tests/phase7.verification.test.ts` | `PASS` |
| 7.15.2 | Security | SQL injection, SVG XSS, CSRF Origin, SSRF allow-list | Automated test | `tests/phase7.verification.test.ts` | `PASS` |
| 7.15.3 | Security | Session rotation, revocation, key-ring rotation & secret redaction | Automated test | `SessionManager`, `KeyRing`, `StructuredLogger` | `PASS` |
| 7.16.1 | Deployment | Live staging deployment (Vercel + hosted DB/worker) | CLI / Hosting | `vercel` authenticated, but hosted DB/Redis/worker not provisioned | `BLOCKED` |
| 7.17.1 | Performance | Progressive load test (5→25→50→100→5 VUs) | `k6` live local run | `scripts/load-test.k6.js` (`3,688` reqs, `P95=6.66ms`, `429` rate limit triggered at 300 writes) | `PARTIAL` |
| 7.18.1 | Operations | Incident simulation, log redaction & audit chain | Automated test + runbooks | `docs/INCIDENT_RESPONSE.md`, `docs/DISASTER_RECOVERY.md` | `PASS` |
