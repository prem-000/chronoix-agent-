# Chronix Phase 7 — Security Test Report

**Scope:** OWASP ASVS-oriented automated security verification across Chronix runtime, API gateway, filesystem sandbox, GitHub research client, diagram SVG exporter, session manager, and encryption key ring.  
**Disclaimer:** This report documents internal automated verification against OWASP ASVS-style threat classes. It does **not** constitute formal third-party OWASP ASVS certification.

---

## Verified Security Controls

| Control Area | Test / Mechanism | Observed Result |
| --- | --- | --- |
| **Read-Only Workspace FS & Traversal/Symlink Protection** | `tests/phase1.security.test.ts` (11 tests, including property-style path traversal fuzzing, symlink/junction escape blocking, `.gitignore`/`.chronixignore`, secret file exclusion, and tree hash invariance) | `PASS` (11/11) |
| **Tenant Isolation / Cross-Tenant IDOR** | `tests/phase7.production.test.ts` & `tests/phase7.verification.test.ts`: User B attempts to read User A's workspaces, files, conversations, runs, and GitHub connection status | `PASS` (HTTP `403` on direct IDOR; empty lists on scoped queries) |
| **SQL Injection Resistance** | `tests/phase7.verification.test.ts` (`' OR '1'='1` in route params) + parameterized queries across `SqliteStore` and `Postgres*Repository` | `PASS` (HTTP `404`, no table leak/mutation) |
| **SVG / Stored XSS Neutralization** | `exportDiagramToSvg` (`src/diagrams/exporters/svgExporter.ts`) XML-escapes `<`, `>`, `"`, `'`, `&` in diagram titles and node labels | `PASS` (`<script>` → `&lt;script&gt;`) |
| **CSRF Origin Verification** | `POST /api/conversations` with untrusted `Origin: https://evil.attacker.example` | `PASS` (HTTP `403`) |
| **SSRF Endpoint & Host Allow-List** | `GitHubReadOnlyClient.requestGet` enforces hardcoded `https://api.github.com` base URL, `GET`-only policy, and path allow-list (`http://169.254.169.254/latest/meta-data/` rejected) | `PASS` |
| **Session Lifecycle & Revocation** | Register, login (`HttpOnly`, `SameSite=Lax`), `/v1/auth/rotate` (old token rejected), `/v1/auth/logout` (token returns HTTP `401`) | `PASS` |
| **AES-256-GCM Key Ring & Rotation** | `KeyRing` encrypts with active key version, decrypts historical versions, and throws `Unknown encryption key version` on unknown versions | `PASS` |
| **Secret Redaction in Structured Logs** | `StructuredLogger` (`sanitizeLogObject`) redacts `token`, `authorization`, `password`, `secret`, `api_key`, and GitHub/Bearer token patterns | `PASS` (`[REDACTED]`) |
| **Audit Hash-Chain Integrity** | `AuditLogger.verifyChain()` across denied/allowed operations | `PASS` |

---

## Known Limitations

- No external DAST/pentest scanner (e.g., OWASP ZAP) was run against a hosted staging URL because live staging deployment is `BLOCKED` pending managed DB/worker provisioning.
- Rate limiting is currently in-memory per runtime instance (`SlidingWindowRateLimiter`); multi-instance hosted deployments should back rate limits with Redis.
