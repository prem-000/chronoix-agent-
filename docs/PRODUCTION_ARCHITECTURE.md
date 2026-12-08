# Chronix — Production Architecture & Threat Model (Phase 7)

## 1. Deployment Boundary & Separation of Concerns

```mermaid
flowchart TB
  User["User Browser"]
  Vercel["Hosted App (Vercel): Next.js Dashboard + Auth + Short-Lived API Proxy"]
  PG[("Managed PostgreSQL: Users, Conversations, Runs, Evaluations")]
  Redis[("Managed Redis: Distributed Checkpoints & Rate-Limit State")]
  Worker["Persistent Worker Service: Agent Worker + Evaluation Worker"]
  LocalAgent["Local Chronix Workspace Agent: Read-Only FS Gateway + SQLite Local Index"]

  User <-->|"HTTPS + HttpOnly Cookie + SSE"| Vercel
  Vercel -->|"SQL / Pool"| PG
  Vercel -->|"Enqueue Jobs"| PG
  Vercel <-->|"SSE Replay"| PG
  Worker -->|"Atomic Claim / Lease"| PG
  Worker <-->|"Checkpoints"| Redis
  Worker -->|"Read-Only Workspace RPC"| LocalAgent
```

## 2. Deployment Compatibility Matrix

| Component | Recommended Host | Why | Restart Behaviour |
|---|---|---|---|
| **Dashboard & Auth Proxy** | Vercel (Next.js) | Stateless UI + HttpOnly cookie proxy | Zero state loss; browser reconnects SSE via `Last-Event-ID` |
| **Short-lived API** | Vercel / Node API | Request validation, job enqueue, SSE replay | Stateless; durable state in DB |
| **Agent & Eval Workers** | Persistent Worker (Fly/Render/VM) | Long-running LangGraph & evaluation jobs (>300s) | Leases expire; abandoned jobs recovered by healthy workers |
| **Relational Data** | Managed PostgreSQL (hosted) / SQLite (local) | Serverless filesystems are ephemeral | ACID persistence + backups |
| **Checkpoints & Quotas** | Managed Redis | Thread-scoped LangGraph checkpoints | `RedisCheckpointError` surfaced cleanly on disconnect |
| **Workspace FS Access** | Local Chronix Agent | Vercel has zero access to user's local disk | Read-only FS Gateway; tree hash invariance |

## 3. Secret Ownership Boundaries
- **Browser**: Zero secrets. Holds only an `HttpOnly`, `SameSite=Lax`, `Secure` (prod) session cookie.
- **Hosted Server / Worker**: `SESSION_SECRET` (session signing), `ENCRYPTION_KEY` + `ENCRYPTION_KEY_VERSION` (AES-256-GCM integration credentials), `DATABASE_URL`, `REDIS_URL`, LLM provider keys.
- **Local Agent**: `LOCAL_AGENT_TOKEN` (distinct from session & encryption keys), authorized canonical workspace roots.

## 4. STRIDE Threat Model Summary
- **Spoofing**: Session rotation, expiry, `Origin` checks, distinct signing key.
- **Tampering**: Append-only hash-chained audit log, read-only FS Gateway, AES-256-GCM auth tags.
- **Repudiation**: Structured security logs + immutable `audit_events` with `tenant_id`, `request_id`, `run_id`.
- **Information Disclosure**: Strict `owner_id` tenant scoping on every query (IDOR defense), secret redaction in logs/errors.
- **Denial of Service**: Per-account/IP/workspace rate limits, concurrent run quotas, body size caps, max graph/index limits.
- **Elevation of Privilege**: Independent authentication vs workspace authorization + RBAC permission checks (`workspace:read`, `run:create`, etc.).

## 5. Deployment ADRs
- **ADR-019**: Separate local workspace agent from hosted Vercel dashboard; never assume serverless access to local filesystems.
- **ADR-020**: Use a durable database-backed job queue with atomic leases and heartbeats rather than relying on serverless request handlers or Redis checkpoints alone.
- **ADR-021**: Enforce cryptographic key separation (`session_signing`, `credential_encryption`, `local_agent_auth`) with versioned AES-256-GCM rotation.
