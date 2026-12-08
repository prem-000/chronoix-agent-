# Chronix — Local Development Setup

## Prerequisites
- **Node.js:** `v20.x` (`v20.20.2` verified)
- **npm:** `10.8.2` (pinned via `packageManager` in `package.json`)
- **PostgreSQL:** `18.x` (verified on `127.0.0.1:5432`)
- **Redis (optional for single-user local dev, required for distributed checkpoints):** `127.0.0.1:6379`
- **OpenCode CLI (optional, for `opencode_cli` / Big Pickle mode):** Install `opencode` and run `opencode auth login` so `opencode models` lists `opencode/big-pickle`.

## 1. Install Dependencies
```powershell
npm install
npm --prefix apps/dashboard install
```

## 2. Environment Configuration
Copy `.env.example` to `.env.local` (never commit `.env.local` or real secrets):
- `CHRONIX_PORT_API=8787` (Dashboard runs on `3000`; never use `3002`)
- `DATABASE_URL=postgresql://postgres@127.0.0.1:5432/chronix_dev`
- `REDIS_URL=redis://127.0.0.1:6379`
- `CHRONIX_EXECUTION_MODE=auto` (`auto` | `opencode_cli` | `direct_api`)
- `OPENCODE_CLI_ENABLED=true` (enables `OpenCodeCliProvider` for `opencode/big-pickle`)
- `OPENCODE_MODEL=opencode/big-pickle`
- Set distinct 32+ byte values for `CHRONIX_SESSION_SECRET` and `CHRONIX_ENCRYPTION_KEY`.

## 3. Start Local Services
```powershell
# Terminal 1 — Backend API (127.0.0.1:8787)
npm run dev

# Terminal 2 — Next.js Dashboard (127.0.0.1:3000)
npm --prefix apps/dashboard run dev
```

## 4. Verify Health & Tests
```powershell
npm run contracts:validate
npm run typecheck
npm test
npm --prefix apps/dashboard test
```
