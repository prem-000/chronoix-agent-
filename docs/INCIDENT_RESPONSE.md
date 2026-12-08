# Chronix — Incident Response Runbooks

## 1. Compromised Integration Credentials (GitHub PAT / LLM API Key)
1. **Revoke**: Call `DELETE /v1/github/disconnect` (or revoke the PAT in GitHub Settings).
2. **Rotate**: Issue a new fine-grained read-only token and rotate `CHRONIX_ENCRYPTION_KEY_VERSION`.
3. **Audit**: Inspect `audit_events` for `github.request` / `llm.request` during the exposure window.

## 2. Suspected Cross-Tenant Data Access (IDOR)
1. **Isolate**: Revoke affected user sessions (`sessions.revoked_at = NOW()`).
2. **Investigate**: Query `audit_events` and structured security logs by `tenant_id` and `request_id`.
3. **Remediate**: Patch missing `assertResourceOwnership` check, add regression test, notify affected users.

## 3. Database Corruption
1. **Halt**: Stop worker and API instances.
2. **Verify**: Run `PRAGMA integrity_check` via `verifySqliteIntegrity`.
3. **Restore**: Restore from the latest verified online backup (`restoreSqliteDatabase`) and replay migrations.

## 4. Worker Execution Failure / Stuck Jobs
1. **Inspect**: Query `jobs` (`status = 'RUNNING'` with expired `lease_expires_at`) and `dead_letter_jobs`.
2. **Recover**: Run `DurableJobQueue.recoverAbandonedJobs()` to requeue expired leases.

## 5. Encryption-Key Compromise
1. **Add New Key**: Provision `CHRONIX_ENCRYPTION_KEY` under a new `keyVersion` (`v2`) in `KeyRing`.
2. **Rotate**: Run `GitHubAuthStore.rotateCredentials()` to re-encrypt all stored credentials with `v2`.
3. **Retire Old Key**: Remove `v1` from `KeyRing` after verification.

## 6. LLM / GitHub Provider Outage
1. Verify `/v1/providers/health` and `/v1/github/status`.
2. Rely on LLM Router bounded fallback / evidence-only mode and GitHub partial-result reporting.

## 7. Unusual API Traffic / Abuse
1. Review `SlidingWindowRateLimiter` 429 events and `api.request_denied` audit logs.
2. Tighten `MAX_CONCURRENT_RUNS_PER_USER` and per-IP/account rate limits.
