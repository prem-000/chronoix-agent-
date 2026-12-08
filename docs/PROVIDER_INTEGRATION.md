# Chronix — LLM & External Provider Integration

## 1. Execution Modes (`CHRONIX_EXECUTION_MODE`)
Chronix supports configurable provider routing via `LLMRouter` (`src/llm/router/llmRouter.ts`) and `/v1/providers/settings`:
1. **`opencode_cli`**: Routes exclusively to CLI-backed providers (`OpenCodeCliProvider`). Authentication/permission errors fail immediately without silently switching providers.
2. **`direct_api`**: Routes exclusively to HTTP API providers (`OpenAICompatibleProvider`).
3. **`auto`** (default): Uses enabled providers ordered by priority.

---

## 2. OpenCode CLI & Big Pickle (`src/llm/providers/opencodeCli.provider.ts`, `bigPickle.config.ts`)
- **Model Identifier:** `opencode/big-pickle` (`BIG_PICKLE_MODEL_ID`, 200k context, 32k max output).
- **Controlled Process Execution:** Uses `child_process.spawn` with `shell: false`, structured arguments (`['-p', prompt, '-m', model, '-q', '-f', 'json']`, plus `['-s', sessionId]` for session continuity), `buildSafeCliEnv()` (strips Chronix secrets), `timeout_ms` + `SIGTERM` enforcement, and `AbortSignal` cancellation.
- **CLI Detection & Availability:** `detectCli()` runs `opencode --version`; `checkModelAvailability()` runs `opencode models`.
- **Honest Usage Accounting:** Token counts (`tokens_in`, `tokens_out`) are recorded only when explicitly emitted by CLI JSON output; otherwise `0` is reported without fabricating cost or token usage.
- **Verification Status:**
  - **Mocked CLI Suite (`tests/phase9.opencode.mocked.test.ts`):** `PASS` (6/6 tests: ENOENT missing CLI, unavailable model, Big Pickle execution + session continuity, streaming, timeout, cancellation, crash, auth non-fallback, orchestration + evaluation).
  - **Real OpenCode CLI (`tests/phase9.opencode.real.test.ts`):** `detectCli()` verified `installed: false` on this host; live `opencode/big-pickle` execution is **Blocked by external infrastructure** (`opencode` binary is not installed/authenticated on this machine).

---

## 3. Direct OpenAI-Compatible Providers (`src/llm/providers/openaiCompatible.provider.ts`)
- Verified over live loopback HTTP (`tests/phase8.e2e.test.ts`: `healthCheckAll`, SSE streaming, `429` fallback, token usage).
- Live cloud LLM calls remain **Blocked by external infrastructure** (no API keys configured locally).

---

## 4. GitHub Research Provider (`src/github/client/githubClient.ts`)
- Enforces `https://api.github.com`, `GET`-only, path allow-list (SSRF protection), and audit logging. Verified live against `honojs/hono` (`tests/phase8.e2e.test.ts`).
