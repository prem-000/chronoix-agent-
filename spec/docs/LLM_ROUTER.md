# Chronix — LLM Router

A provider abstraction layer so agents never depend on a single model vendor. The router chooses a model per task profile, enforces budgets, and falls back on failure.

> **Verification note.** OpenCode and the "Big Pickle" model/API are named as targeted providers. Their exact endpoints, auth methods, model IDs, rate limits and terms **must be verified from their current official documentation** before implementation. This document defines the *integration contract* and leaves provider-specific values as configuration, not hard-coded assumptions.

## 1. Goals
1. One interface for all providers (chat, tool calling, structured output, streaming, embeddings).
2. Automatic fallback and retry with clear telemetry.
3. Policy control over what data may leave the machine.
4. Cost, latency and token budgets per task.

## 2. Architecture
```mermaid
flowchart LR
  AG[Agents] --> R[LLM Router]
  R --> POL[Policy: data egress, budgets]
  POL --> SEL[Model selector by task profile]
  SEL --> A1[OpenCode adapter]
  SEL --> A2[Big Pickle adapter]
  SEL --> A3[OpenAI-compatible adapter]
  SEL --> A4[Local model adapter e.g. Ollama]
  A1 & A2 & A3 & A4 --> N[Normalizer: response, usage, errors]
  N --> R
  R --> T[(Telemetry + audit)]
```

## 3. Provider Interface (TypeScript)
```ts
interface LLMProvider {
  id: string;
  capabilities: { toolCalling: boolean; jsonSchemaOutput: boolean; streaming: boolean; embeddings: boolean; maxContextTokens: number };
  generate(req: LLMRequest): Promise<LLMResponse>;
  stream(req: LLMRequest): AsyncIterable<LLMStreamEvent>;
  embed?(req: EmbedRequest): Promise<EmbedResponse>;
  health(): Promise<ProviderHealth>;
}
```
Schemas: `contracts/llm-request.schema.json`, `contracts/llm-response.schema.json`.

## 4. Provider Configuration
```yaml
providers:
  - id: opencode
    type: opencode            # adapter; endpoint/auth per official docs
    base_url: ${OPENCODE_BASE_URL}
    api_key_ref: keychain:opencode
    enabled: true
  - id: big-pickle
    type: big-pickle          # verify API shape from official docs
    base_url: ${BIG_PICKLE_BASE_URL}
    api_key_ref: keychain:big_pickle
    enabled: true
  - id: openai-compatible
    type: openai_compatible
    base_url: ${OPENAI_COMPAT_BASE_URL}
    api_key_ref: keychain:openai_compat
    enabled: false
  - id: local
    type: openai_compatible
    base_url: http://localhost:11434/v1
    enabled: false
routing:
  profiles:
    planning:      { prefer: [opencode, big-pickle], fallback: [local] }
    code_analysis: { prefer: [opencode, big-pickle], fallback: [openai-compatible] }
    synthesis:     { prefer: [big-pickle, opencode], fallback: [local] }
    embeddings:    { prefer: [local, openai-compatible] }
```
Model identifiers are set per provider in config and validated against the provider's model list at startup (no assumed model names).

## 4a. Task Profiles
| Profile | Needs | Notes |
|---------|-------|-------|
| `planning` | Reliable structured output | Low temperature |
| `code_analysis` | Long context, code understanding | Prefer larger context |
| `synthesis` | Faithful summarization with citations | Evidence passed in prompt |
| `evaluation_judge` | Deterministic, rubric-bound | Never sole source of pass/fail; evidence-based |
| `embeddings` | Vector output | Fixed model per index; changing requires reindex |

## 5. Selection & Fallback Algorithm
1. Filter providers by: enabled, healthy, capabilities required, context fit, egress policy.
2. Order by profile preference, then recent success rate, then latency.
3. Call; on failure classify error:
   - **Retryable** (timeout, 429, 5xx): retry with exponential backoff + jitter (max 2), honoring `retry-after`.
   - **Provider-fatal** (401, model not found): mark degraded; move to next provider.
   - **Request-fatal** (invalid input/ context overflow): shrink context (summarize/trim retrieval) once, then fail.
4. Circuit breaker: after N consecutive failures a provider is open for a cooldown period.
5. If all fail: return an **evidence-only response** (no LLM prose), flagged `llm_unavailable`.

```mermaid
flowchart TD
  A[Request] --> B[Eligible providers]
  B --> C[Try provider 1]
  C -->|ok| Z[Return]
  C -->|retryable| D[Backoff + retry]
  D -->|ok| Z
  D -->|fail| E[Try provider 2]
  C -->|fatal| E
  E -->|ok| Z
  E -->|fail| F[Try fallback list]
  F -->|ok| Z
  F -->|fail| G[Evidence-only response + llm_unavailable]
```

## 6. Data Egress Policy
| Mode | Meaning |
|------|---------|
| `local_only` | Only local providers; no workspace text leaves the machine |
| `snippets` (default) | Only retrieved snippets needed for the question, secret-scanned and redacted |
| `full_context` | Larger file context permitted; explicit user opt-in per workspace |

Every outbound call logs provider, token counts, and a hash of content (not content) in audit. Secrets are scanned and redacted before send.

## 7. Structured Output
- Prefer native JSON-schema mode when `jsonSchemaOutput` is true.
- Otherwise: prompt-level schema + validation (Zod/Ajv) + one repair retry.
- Invalid after repair → fail the step; do not accept malformed output.

## 8. Budgets & Telemetry
Per-task limits: max tokens, max cost estimate, max wall time. Metrics: latency, tokens, retries, fallback count, schema-failure rate per provider.

## 9. Testing
- Contract tests per adapter against recorded fixtures.
- Chaos tests: simulate 429/5xx/timeouts and verify fallback.
- Golden tests for structured output validity.
