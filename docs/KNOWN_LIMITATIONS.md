# Chronix — Known Limitations & Honest Capability Disclosures

1. **Mastra Runtime (`src/agents/mastraAdapter.ts`):** Uses an in-repo Mastra-style tool/agent adapter (`AgentTool`, `runAgentTool`, Zod schema validation). Native `@mastra/core` is **not** installed or executed (**Not implemented**).
2. **External Cloud LLM Providers:** `OpenAICompatibleProvider` + `LLMRouter` are implemented and verified over live loopback HTTP, but live cloud LLM calls (OpenAI/Anthropic/Gemini/OpenRouter) and local Ollama are **Blocked by external infrastructure** in this environment because no API keys or Ollama server are configured.
3. **Redis & Docker Infrastructure:** Docker Desktop daemon is not running and no Redis server is listening on `127.0.0.1:6379`. Live Redis integration is **Blocked by external infrastructure**; controlled Redis outage handling was verified via `ioredis`.
4. **Live Vercel Staging Deployment:** **Blocked by external infrastructure** pending managed PostgreSQL, Redis, and background worker provisioning.
5. **Next.js Production Build File Lock:** Running `next build` while an existing `next` process (`PID 24788`) holds `apps/dashboard/.next/trace` fails with `EPERM` on Windows; stop the running dashboard server before running `next build`.
6. **Multi-Instance Rate Limiting:** `SlidingWindowRateLimiter` is currently in-memory per runtime instance; multi-instance hosted deployments should back rate limits with Redis.
