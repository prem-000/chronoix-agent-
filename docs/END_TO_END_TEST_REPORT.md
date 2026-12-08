# Chronix Phase 8 — End-to-End Test Report

**Date:** 2026-12-04  
**Suites Executed:**
- Backend (`npm test`): **10 test files, 56/56 tests passed**
- Dashboard (`npm --prefix apps/dashboard test`): **5 test files, 20/20 tests passed**
- Real PostgreSQL 18 (`127.0.0.1:5432/chronix_dev`): migrations, CRUD, MVCC `ROLLBACK`, restart persistence, `pg_dump`/`psql` restore

---

## End-to-End Scenario Verification (`tests/phase8.e2e.test.ts`)

| Step | Scenario Action | Observed Result |
| --- | --- | --- |
| 1 | Authorize & index TypeScript (`orders-api`) and Python (`analytics-worker`) projects | `PASS` — `hono` and `fastapi` detected from manifests; traversal to `../forbidden-dir/secret.txt` blocked with HTTP `403`; workspace disconnect (`DELETE`) returned `200`. |
| 2 | Create conversation & start architecture analysis run (`POST /api/conversations/:id/runs`) | `PASS` — returned `202`, orchestrated run transitioned to `completed`. |
| 3 | Generate architecture & dependency diagrams from indexed project | `PASS` — `GET /v1/workspaces/:id/diagram?type=architecture` and `?type=dependency` returned `200`; ELK layout, Mermaid (`flowchart`), and SVG (`<svg`) exports succeeded. |
| 4 | Evaluate actual stored conversation & run (`POST /v1/evaluations`) | `PASS` — returned `200` with persisted `evaluation_id`. |
| 5 | Restart Chronix (`store.close()` + `bootstrapRuntime()`) & restore conversation | `PASS` — `GET /api/conversations/:id` returned `200` with preserved `workspace_id` and ordered messages. |
| 6 | Live public GitHub inspection (`GitHubReadOnlyClient`) | `PASS` — fetched `honojs/hono` metadata and `package.json` live from `https://api.github.com`. |
| 7 | Dual HTTP LLM provider routing (`OpenAICompatibleProvider` + `LLMRouter`) | `PASS` — `healthCheckAll()` healthy, HTTP `429` from primary triggered fallback to secondary, SSE streaming and token usage (`12` in / `5` out) verified. |
