# Chronix — Deployment Guide (Vercel + Persistent Services)

## Architecture Boundary
- **Vercel (Next.js Dashboard):** Hosts the UI and `/api/chronix/*` proxy (`apps/dashboard`). Never expects direct filesystem access to a user's local machine or local CLI binaries.
- **Persistent Control Plane:** Managed PostgreSQL (`DATABASE_URL`) + Managed Redis (`REDIS_URL`).
- **Execution Worker (Hosted OpenCode / Agent Worker):** Persistent Node.js worker (`AgentWorker` + `DurableJobQueue`) deployed outside Vercel serverless functions. If hosted `opencode/big-pickle` execution is desired, run the worker on a dedicated container/VM with the `opencode` CLI installed and authenticated via `opencode auth login`.
- **Local Workspace Agent:** Runs on the user's workstation (`127.0.0.1:8787`), enforcing read-only filesystem access via `ReadOnlyFsGateway`.

## Required Production Environment Variables
- `APP_ENV=production`
- `CHRONIX_SESSION_SECRET` (distinct 32+ byte secret)
- `CHRONIX_ENCRYPTION_KEY` (distinct 32+ byte secret)
- `CHRONIX_ENCRYPTION_KEY_VERSION=v1`
- `CHRONIX_LOCAL_AGENT_TOKEN`
- `CHRONIX_API_URL` (for Vercel dashboard proxy)
- `CHRONIX_EXECUTION_MODE` (`auto` | `opencode_cli` | `direct_api`)
- `OPENCODE_CLI_ENABLED` / `OPENCODE_MODEL=opencode/big-pickle` (on worker host if using OpenCode CLI)
- `DATABASE_URL` (managed PostgreSQL)
- `REDIS_URL` (managed Redis)

## Current Staging Status
- **Status:** `Blocked by external infrastructure`
- `vercel` CLI is authenticated (`premmkuruva-5726`), and dashboard TypeScript + Vitest suites pass, but live staging deployment requires provisioning managed PostgreSQL, Redis, and worker endpoints first.
