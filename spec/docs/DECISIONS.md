# Chronix — Architecture Decision Records

Format: **Context → Decision → Consequences → Status**. New decisions append; superseded ones are marked, never deleted.
Status values: `Accepted` · `Proposed` · `Needs verification` · `Superseded`.

---
## ADR-001 — Read-only by construction
**Context:** Agents that edit or install into user projects can corrupt work; prompt rules are unreliable.
**Decision:** No write tools exist in workspace scope. FS Gateway is read-only; sandboxes use snapshots/read-only mounts. Experiments never touch originals.
**Consequences:** Users apply recommendations themselves; slower "magic", far higher trust. Needs rigorous safety tests.
**Status:** Accepted

## ADR-002 — Local-first runtime
**Context:** Source code is sensitive.
**Decision:** Indexing, FS access and sandboxing run locally; external calls limited to GitHub and configured LLM providers under an egress policy.
**Consequences:** Setup requires Node and Docker; offline mode partially possible with local models.
**Status:** Accepted

## ADR-003 — Evidence-first evaluation, no single confidence percentage
**Context:** LLM confidence scores are uncalibrated.
**Decision:** Seven independent dimensions each with evidence; `not_evaluated` is explicit.
**Consequences:** More UI complexity; far more honest.
**Status:** Accepted

## ADR-004 — Display search time and repository update time separately
**Context:** "Recently indexed" ≠ "recently maintained".
**Decision:** Search record (timestamp + timezone) plus per-repo commit, release, `pushed_at`, `updated_at`, and retrieval timestamps. Filter on `pushed`; display latest commit/release too.
**Consequences:** More API calls per candidate (budgeted via caching).
**Status:** Accepted

## ADR-005 — Rank by relevance + freshness + quality (not newest-first)
**Decision:** Weighted composition with visible, adjustable weights; unknown freshness excluded and flagged, not scored.
**Consequences:** Needs benchmark tuning.
**Status:** Accepted

## ADR-006 — Mastra for agents, LangGraph.js for orchestration
**Context:** Need typed agents plus stateful, checkpointed, conditional workflows with bounded retries.
**Decision:** Mastra agents invoked as nodes inside LangGraph.js graphs; only the orchestrator calls agents.
**Consequences:** Two frameworks to maintain; thin adapter layer; pin versions. Re-evaluate if overlap causes friction.
**Status:** Accepted (re-verify framework capabilities at Phase 3 start)

## ADR-007 — TypeScript end to end
**Decision:** Node.js + TS (strict) for runtime, API (Hono) and UI (Next.js); schemas drive types.
**Consequences:** Single language; some ML tooling (cross-encoders) may need a service or ONNX runtime.
**Status:** Accepted

## ADR-008 — Storage split: SQLite + PostgreSQL/pgvector + Redis
**Decision:** SQLite for local workspace metadata/audit; Postgres+pgvector for knowledge and embeddings; Redis for task memory.
**Consequences:** More moving parts for a local tool; justified by vector search and team mode. Revisit single-store (Postgres only or SQLite + vector extension) if setup friction is high.
**Status:** Accepted, with review at M1 retrospective

## ADR-009 — Hybrid retrieval (BM25 + vector + RRF + MMR + cross-encoder)
**Decision:** Lexical and semantic retrieval fused with RRF, diversified with MMR, reranked with a cross-encoder on the top-K.
**Consequences:** Reranker latency; K and model chosen by benchmark.
**Status:** Accepted

## ADR-010 — Memory is retrieval, not retraining
**Decision:** Knowledge records with provenance, versions, timestamps, revalidation. Failed experiments stored as failed, never validated.
**Status:** Accepted

## ADR-011 — Docker for disposable experiments; label-based ownership cleanup
**Decision:** Non-root, capability-dropped, resource-limited containers; delete only resources carrying Chronix labels; verify absence before reporting cleanup.
**Consequences:** Docker is a prerequisite for experiments (not for M1).
**Status:** Accepted

## ADR-012 — JSON Schema as contract source of truth
**Decision:** `/contracts/*.schema.json` generate types/validators; examples validated in CI.
**Status:** Accepted

## ADR-013 — LLM Router with provider adapters and evidence-only fallback
**Context:** OpenCode and Big Pickle are targeted providers; their API specifics are not assumed here.
**Decision:** Generic provider interface; adapters configured, not hard-coded; fallback chain; final fallback returns evidence-only output.
**Consequences:** Adapter details finalized after reading official provider docs.
**Status:** Needs verification (provider specifics)

## ADR-014 — GitHub read-only via allow-listed GET endpoints; fine-grained PAT / device flow
**Decision:** Method + path allow-list in the client; credentials in OS keychain.
**Consequences:** Private repo research deferred (P2).
**Status:** Accepted; verify endpoint/limit details against current GitHub docs

## ADR-015 — Mermaid source + interactive graph renderer
**Decision:** Mermaid as portable text source; interactive renderer for exploration. Library choice (React Flow vs Cytoscape.js vs other) open.
**Consequences:** Two representations kept consistent via a shared graph JSON model (`diagram.schema.json`).
**Status:** Proposed (renderer choice pending prototype)

## ADR-016 — Concise-by-default chat
**Decision:** Direct answer first; evidence, logs and metadata collapsed.
**Status:** Accepted

## ADR-017 — Prompt-injection posture: untrusted content is data
**Decision:** Tool allow-lists, no destructive tools, UI-mediated approvals, schema validation.
**Status:** Accepted

## ADR-018 — Timestamps from the runtime clock with IANA timezone
**Decision:** LLMs never generate timestamps. Store UTC plus local time and timezone name.
**Status:** Accepted

## Open Questions
1. Desktop packaging (Electron/Tauri) vs browser-only?
2. Single-store simplification for local mode?
3. Cross-encoder hosting: local ONNX vs provider API?
4. Private-repo research: when, and with what extra safeguards?
