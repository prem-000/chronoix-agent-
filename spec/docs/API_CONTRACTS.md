# Chronix — API Contracts

All boundaries are defined by **JSON Schema (draft 2020-12)** files in [`../contracts`](../contracts). Schemas are the source of truth; TypeScript types and Zod/Ajv validators are generated from them. Every payload includes `schema_version` (semver; breaking changes bump major).

## 1. Conventions
| Topic | Convention |
|-------|------------|
| Base URL | `http://127.0.0.1:{port}/v1` (local only by default) |
| Auth | Per-session bearer token issued at startup; `Origin` check |
| Content type | `application/json`; streaming via `text/event-stream` (SSE) |
| IDs | Prefixed ULIDs: `task_`, `msg_`, `ws_`, `rr_` (research report), `ev_` (evidence), `eval_`, `exp_`, `mem_`, `aud_` |
| Timestamps | RFC 3339 / ISO 8601 with offset. Runtime clock only. Research records also carry `timezone` (IANA) |
| Unknown data | `{ "status": "unavailable", "reason": "..." }` — never null-as-guess |
| Tracing | Header `X-Trace-Id` in/out; stored in `trace_id` |
| Idempotency | Header `Idempotency-Key` on POSTs that start work |
| Errors | `error.schema.json` with stable `code` |
| Pagination | `?limit=&cursor=`; response `next_cursor` |

## 2. Endpoint Catalog

### Chat
| Method | Path | Request | Response |
|--------|------|---------|----------|
| POST | `/chat/messages` | `chat-request` | `202` `{task_id, stream_url}` |
| GET | `/chat/messages/{id}` | — | `chat-response` |
| GET | `/tasks/{task_id}/events` | — | SSE of `stream-event` |
| POST | `/tasks/{task_id}/cancel` | — | `{status}` |
| POST | `/tasks/{task_id}/approvals/{approval_id}` | `{decision: approve|deny}` | `{status}` |

### Workspace
| Method | Path | Request | Response |
|--------|------|---------|----------|
| POST | `/workspaces` | `workspace-authorize-request` | `workspace` |
| GET | `/workspaces/{id}/index` | — | `workspace-index` |
| POST | `/workspaces/{id}/reindex` | — | `202` task |
| GET | `/workspaces/{id}/files?path=` | — | listing (read-only) |
| GET | `/workspaces/{id}/diagram?type=` | — | `diagram` |
| DELETE | `/workspaces/{id}` | — | revoke authorization (does not touch files) |

> There is **no** write endpoint for workspace files. By design.

### Research
| Method | Path | Request | Response |
|--------|------|---------|----------|
| POST | `/research` | `research-request` | `202` task |
| GET | `/research/{rr_id}` | — | `research-report` |
| GET | `/research/{rr_id}/candidates/{n}` | — | `repository-candidate` |

### Evaluation & Experiments
| Method | Path | Request | Response |
|--------|------|---------|----------|
| GET | `/evaluations/{id}` | — | `evaluation-record` |
| POST | `/experiments` | `experiment-request` (requires approval) | `202` task |
| GET | `/experiments/{id}` | — | `experiment-record` |
| GET | `/experiments/{id}/cleanup` | — | `cleanup-record` |

### Memory
| Method | Path | Request | Response |
|--------|------|---------|----------|
| POST | `/memory/search` | `memory-query` | list of `memory-record` + currency status |
| GET/PATCH/DELETE | `/memory/{id}` | — / patch / — | `memory-record` |
| POST | `/memory/{id}/revalidate` | — | `202` task |

### Security, Settings, Providers
| Method | Path | Notes |
|--------|------|-------|
| GET | `/audit/events` | `audit-event` list; filters |
| GET | `/audit/verify` | hash-chain verification result |
| GET/PUT | `/settings` | `settings` |
| GET | `/providers/health` | provider status |

## 3. Core Schemas (summary)

| Schema file | Purpose |
|-------------|---------|
| `common.defs.schema.json` | Shared definitions (ids, timestamps, evidence refs, unavailable) |
| `error.schema.json` | Error envelope |
| `chat-request.schema.json` | User message + options (freshness, memory, experiment permission) |
| `chat-response.schema.json` | Structured assistant response (answer, explanation, approach, evidence, evaluation, diagram, next steps) |
| `stream-event.schema.json` | SSE event union |
| `workspace-authorize-request.schema.json` | Authorize folder(s) read-only |
| `workspace-index.schema.json` | Index summary, stack, dependency graph |
| `research-request.schema.json` | Query + freshness + filters |
| `research-report.schema.json` | Search record + candidates + ranking explanation |
| `repository-candidate.schema.json` | Per-repo verified metadata |
| `evaluation-record.schema.json` | Seven-dimension evaluation |
| `experiment-record.schema.json` | Sandbox run details |
| `cleanup-record.schema.json` | Cleanup + verification evidence |
| `memory-record.schema.json` | Knowledge/failure records |
| `memory-query.schema.json` | Retrieval request |
| `diagram.schema.json` | Mermaid source + graph JSON + traceability |
| `agent-message.schema.json` | Inter-agent `AgentTask`, `AgentResult`, `Plan` |
| `audit-event.schema.json` | Append-only audit events |
| `llm-request.schema.json` / `llm-response.schema.json` | Provider abstraction |
| `settings.schema.json` | Settings |

## 4. Streaming Events (SSE)
`event:` types — `task.started`, `step.started`, `step.progress`, `step.completed`, `step.failed`, `evidence.added`, `approval.requested`, `message.partial`, `message.final`, `task.completed`, `task.failed`, `task.cancelled`.
Each `data:` is a JSON `stream-event`. Clients reconnect with `Last-Event-ID`.

## 5. Inter-Agent Communication
Agents communicate **through the orchestrator** using `AgentTask` → `AgentResult` (see `agent-message.schema.json`).

```json
// AgentTask
{ "schema_version":"1.0.0","task_id":"task_...","step_id":"step_...","agent":"research",
  "input":{...},"constraints":{"max_tokens":8000,"timeout_ms":60000,"allowed_tools":["github.search"]},
  "context_refs":["ev_..."],"trace_id":"..." }

// AgentResult
{ "schema_version":"1.0.0","task_id":"task_...","step_id":"step_...","agent":"research",
  "status":"completed",
  "output":{...},"evidence_refs":["ev_..."],"uncertainties":["license unavailable for 2 repos"],
  "needs":[],"usage":{"tokens_in":0,"tokens_out":0,"duration_ms":0},"errors":[] }
```
Rules: results lacking `evidence_refs` for factual claims are rejected by the orchestrator's validator.

## 6. Error Codes
`validation_error` · `unauthorized` · `forbidden_path` · `write_denied` · `workspace_not_found` · `github_rate_limited` · `github_unavailable` · `llm_unavailable` · `schema_violation` · `experiment_not_approved` · `sandbox_failed` · `cleanup_failed` · `ownership_unclear` · `not_found` · `conflict` · `internal_error`.

## 7. Versioning & Compatibility
Additive changes → minor. Removed/renamed fields → major with a deprecation window. CI runs contract tests and example validation (`contracts/examples/*.json` must validate against their schemas).

## 8. Examples
See `../contracts/examples/`.
