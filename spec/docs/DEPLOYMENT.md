# Chronix — Deployment

## 1. Deployment Modes
| Mode | Description | Components |
|------|-------------|------------|
| **Local (default)** | Everything on the developer machine | Runtime, Next.js, Hono, SQLite, Docker, Postgres+pgvector and Redis in containers |
| **Local + remote knowledge (team)** | Local runtime/FS gateway/sandbox; shared Postgres + Redis | Same, with remote data services over TLS |
| **Hosted dashboard (optional, later)** | Not recommended for workspace access; research/knowledge only | Requires separate threat review |

The FS Gateway and Sandbox Manager always run on the machine that holds the workspace.

## 2. Prerequisites
- Node.js LTS (verify current LTS; pin in `.nvmrc`) and a package manager (pnpm recommended)
- Docker Engine / Docker Desktop (WSL2 on Windows)
- Git
- GitHub token (fine-grained, read-only) — optional but recommended
- At least one configured LLM provider (see `LLM_ROUTER.md`)

## 3. Local Setup
```bash
git clone <repo> chronix && cd chronix
corepack enable && pnpm install
cp .env.example .env            # then edit; never commit .env
docker compose up -d postgres redis      # pgvector-enabled Postgres, Redis
pnpm db:migrate                  # Postgres + SQLite migrations
pnpm dev                         # runs API (Hono) + dashboard (Next.js)
```
First run: open the dashboard → Settings → connect providers/GitHub → authorize a workspace (read-only).

## 4. Environment Variables
| Variable | Required | Description |
|----------|----------|-------------|
| `CHRONIX_PORT_API` | no (default 8787) | Hono API port (bound to 127.0.0.1) |
| `CHRONIX_PORT_WEB` | no (default 3000) | Dashboard port |
| `CHRONIX_DATA_DIR` | no | Local data directory (SQLite, caches, audit) |
| `CHRONIX_SESSION_SECRET` | yes | Random secret for session tokens (generated on first run if absent) |
| `DATABASE_URL` | yes | PostgreSQL connection string (pgvector enabled) |
| `REDIS_URL` | yes | Redis connection string |
| `GITHUB_TOKEN_REF` | no | Keychain reference for GitHub token (preferred over raw env) |
| `GITHUB_TOKEN` | no | Fallback raw token (dev only) |
| `OPENCODE_BASE_URL` / `OPENCODE_API_KEY_REF` | provider | Verify values from official docs |
| `BIG_PICKLE_BASE_URL` / `BIG_PICKLE_API_KEY_REF` | provider | Verify values from official docs |
| `OPENAI_COMPAT_BASE_URL` / `..._KEY_REF` | optional | Generic provider |
| `LLM_EGRESS_MODE` | no (default `snippets`) | `local_only` \| `snippets` \| `full_context` |
| `EMBEDDING_MODEL` / `EMBEDDING_DIM` | yes | Must match pgvector column dimension |
| `SANDBOX_NETWORK_DEFAULT` | no (`none`) | Experiment network policy |
| `SANDBOX_CPU` / `SANDBOX_MEM_MB` / `SANDBOX_TIMEOUT_S` | no | Resource limits |
| `DEFAULT_TIMEZONE` | no | IANA timezone (defaults to system) |
| `LOG_LEVEL` | no | `info` default |
| `TELEMETRY_OPT_IN` | no (`false`) | Content-free aggregate telemetry |

`.env.example` contains **names only**, no real values. Secrets are never written to logs or memory.

## 5. Docker Compose (dev services)
```yaml
services:
  postgres:
    image: pgvector/pgvector:pg16      # pin exact tag/digest in repo
    environment:
      POSTGRES_USER: chronix
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
      POSTGRES_DB: chronix
    ports: ["127.0.0.1:5432:5432"]
    volumes: [pgdata:/var/lib/postgresql/data]
  redis:
    image: redis:7
    ports: ["127.0.0.1:6379:6379"]
volumes: { pgdata: {} }
```
Services bind to loopback only.

## 6. Sandbox Runtime Image
Minimal Node image (non-root user), pinned by digest; no Docker socket; labels applied by Sandbox Manager. A base image build script lives in `/sandbox`. Updated on a schedule; image digest recorded in each `experiment-record`.

## 7. Production / Team Deployment Guidance
- Run Postgres/Redis on managed or hardened hosts; TLS required; network-restricted.
- Per-user schemas or row-level isolation for memory.
- Secrets via a secret manager; rotate regularly.
- API behind authenticated reverse proxy if exposed beyond loopback (not recommended for workspace access).
- Backups: Postgres (PITR), SQLite file snapshots, audit export with hash anchors.
- Observability: structured logs → collector; metrics (Prometheus-compatible); traces (OpenTelemetry).

## 8. Release & CI/CD
CI: typecheck → lint → unit → contract validation → golden/safety tests → sandbox tests → build → SBOM + `npm audit` → benchmark regression gate.
Release: tagged semver; signed artifacts; changelog; migration notes. Optional desktop packaging (e.g., Electron/Tauri) is a later decision.

## 9. Health & Diagnostics
`GET /v1/health` (runtime, DB, Redis, Docker, providers, GitHub rate limit). `pnpm doctor` checks prerequisites and permissions. Diagnostic bundle exports redacted logs only.

## 10. Upgrades & Data Migration
Versioned migrations; embedding model changes require reindex (tracked by `embedding_model_id` on records). Memory records keep `schema_version`; migration scripts are idempotent and audited.

## 11. Uninstall / Data Removal
`pnpm chronix purge --all` removes data dir, Postgres schema, Redis keys, labeled Docker resources (verified). Workspaces are never touched.
