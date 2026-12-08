# Chronix Phase 7 — Load & Recovery Test Report

**Date:** 2026-12-03  
**Tool:** `k6` (`scripts/load-test.k6.js`)  
**Target:** Local Node.js + Hono + SQLite runtime (`http://127.0.0.1:8787`)

---

## Test Execution Summary

Command executed:
```powershell
k6 run --stage 5s:5 --stage 5s:25 --stage 5s:50 --stage 5s:100 --stage 5s:5 scripts/load-test.k6.js
```

*(Note: Stage durations were scaled to `5s` per stage for local progressive verification across 5 → 25 → 50 → 100 → 5 VUs over 25s total; the default `3m30s` schedule remains in `scripts/load-test.k6.js`.)*

---

## Observed Metrics

| Metric | Value | Threshold / Status |
| --- | --- | --- |
| Total HTTP Requests | `3,688` (`144.46 req/s`) | — |
| Iterations Completed | `1,843` (`72.19/s`) | — |
| Peak VUs | `98` active (`100` max configured) | — |
| Latency Average | `2.73 ms` | — |
| Latency Median (P50) | `2.08 ms` | — |
| Latency P90 | `5.00 ms` | — |
| Latency P95 | `6.66 ms` | `< 1500 ms` (`PASS`) |
| Latency Max | `62.24 ms` | — |
| `GET /v1/health` (200 OK) | `1,843 / 1,843` (`100%`) | `PASS` |
| `POST /api/conversations` (201 Created) | `300 / 1,843` (`16%`) | `1,543` rejected with HTTP `429` by single-user rate limiter |
| Overall `http_req_failed` | `41.83%` (`1,543 / 3,688`) | `< 1%` (`THRESHOLD CROSSED` due to single-user rate limit) |

---

## Interpretation & Bottlenecks

1. **Single-Tenant Rate Limiter Verified Under Stress:** All 100 VUs shared one `setup()` user token. Chronix's `SlidingWindowRateLimiter` accurately permitted the first `300` `POST /api/conversations` requests and rejected the remaining `1,543` requests with HTTP `429`.
2. **Low-Latency Local Throughput:** Health and API endpoints maintained `P95 = 6.66 ms` and `max = 62.24 ms` at `144.46 req/s` with zero `5xx` errors or server crashes.
3. **Container Failover Limitation:** Multi-container PostgreSQL/Redis shutdown and worker failover could not be executed locally because the Docker Desktop daemon is not running (`BLOCKED`). Worker lease expiration recovery, dead-letter queuing, and SQLite backup/restore across restart were verified via automated integration tests (`tests/phase7.production.test.ts` and `tests/phase7.verification.test.ts`).
