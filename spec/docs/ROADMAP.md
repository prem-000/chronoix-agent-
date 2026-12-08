# Chronix — Roadmap

Dates are intentionally relative; assign calendar dates at planning time. Each phase has exit criteria that must be demonstrated, not asserted.

## Dependency Overview
```mermaid
flowchart LR
  P0[Phase 0: Foundations] --> P1[Phase 1: Local runtime + read-only FS]
  P1 --> P2[Phase 2: Workspace intelligence]
  P2 --> P3[Phase 3: Chat + Agents]
  P3 --> P4[Phase 4: Timestamped GitHub research]
  P4 --> P5[Phase 5: Retrieval + compatibility]
  P2 --> P6[Phase 6: Diagrams]
  P3 --> P6
  P5 --> P7[Phase 7: Sandbox experiments + cleanup]
  P7 --> P8[Phase 8: Evaluation + memory]
  P6 --> P9[Phase 9: Remaining dashboard]
  P8 --> P9
  P9 --> P10[Phase 10: Hardening + release]
  classDef m fill:#eef,stroke:#446;
  M1((Milestone 1)):::m
  P6 --> M1
  P4 --> M1
```

## Phases

### Phase 0 — Foundations
Prior-art research, final requirements, repo setup, monorepo, TS strict, CI skeleton, contracts folder with schemas.
**Exit:** schemas validate examples in CI; docs frozen at v1.0.

### Phase 1 — Local Runtime & Read-Only Filesystem
Node/TS runtime, Hono API skeleton, FS Gateway (allow-list, symlink handling, ignore rules), audit logger with hash chain, SQLite.
**Exit:** safety test suite shows zero writes; path-traversal tests pass; workspace hash unchanged after tasks.

### Phase 2 — Workspace Indexing & Project Understanding
Stack detection, manifests/lockfile parsing, dependency graph, chunking, lexical index, architecture summary.
**Exit:** golden repos produce expected architecture/dependencies; citations resolve to real files.

### Phase 3 — Intelligence Chat & Agent Core
Next.js chat UI with streaming, LLM Router (≥2 providers + fallback), Mastra agents (Planner, Workspace), LangGraph.js orchestration with checkpoints.
**Exit:** concise evidence-backed answers about a local project; fallback verified by chaos tests.

### Phase 4 — Time-Aware GitHub Research
GitHub client (read-only allow-list), search + enrichment, freshness controls, search record with timezone, dual-time display.
**Exit:** every report has search timestamp + per-repo update times; fabrication test = 0; rate-limit handling verified.

### ▶ Milestone 1 (First deliverable)
Working local project analyzer + concise evidence-backed chat + timestamped GitHub research + architecture diagrams (needs Phase 6 basics).

### Phase 5 — Retrieval, Reranking & Compatibility
BM25 + pgvector + RRF + MMR + cross-encoder; score composition; compatibility checks; Research Explorer comparison.
**Exit:** benchmark nDCG@10 baseline recorded; compatibility results match labeled cases.

### Phase 6 — Diagrams & Dependency Visualization
Mermaid generation from facts; interactive renderer; traceability; export.
**Exit:** 100% nodes traceable; accessibility text outline available.

### Phase 7 — Disposable Experiments & Cleanup
Sandbox Manager, approval flow, experiment records, label-based cleanup + verification, orphan reaper.
**Exit:** fault-injection tests leave zero labeled residue; cleanup `verified` only after checks.

### Phase 8 — Evaluation & Long-Term Memory
Seven-dimension evaluation engine, rubric versioning, memory store (validated/failed/unresolved), currency checks, revalidation, Memory & Learning UI.
**Exit:** failed experiments never retrievable as validated; stale detection test passes; reuse improves relevance on repeat tasks (measured).

### Phase 9 — Remaining Dashboard Pages
Idea Intelligence, Agent Center, Evaluation Center, Security & Audit, Settings completion.
**Exit:** all pages meet UI spec acceptance and accessibility checks.

### Phase 10 — Benchmarks, Security Testing & Release
Full benchmark run, red-team/prompt-injection suite, dependency audit, performance tuning, docs, packaging.
**Exit:** all non-negotiable rules demonstrated by automated tests; release candidate signed.

## Milestones
| ID | Milestone | Phases | Success signal |
|----|-----------|--------|----------------|
| M1 | Local analyzer + timestamped research + diagrams | 0–4, 6 (basic) | Acceptance criteria in `PRODUCT_REQUIREMENTS.md` §4 |
| M2 | Smart research & compatibility | 5 | Ranking benchmark baseline |
| M3 | Safe experimentation | 7 | Verified cleanup under faults |
| M4 | Learning agent | 8 | Memory reuse measurable benefit |
| M5 | Full platform v1.0 | 9–10 | All gates pass |

## Risks & Mitigations
| Risk | Impact | Mitigation |
|------|--------|-----------|
| GitHub rate limits / API changes | Research incomplete | Caching, conditional requests, partial-result UX, verify docs each phase |
| LLM provider instability (incl. OpenCode / Big Pickle availability) | Degraded answers | Router fallback, local model option, evidence-only mode |
| Scope creep | Delays M1 | Keep M1 narrow; defer P2 items |
| Sandbox complexity on Windows | Platform gaps | WSL2 requirement documented; CI on Linux first |
| Stale/poisoned memory | Wrong advice | Provenance, currency checks, review UI |
| Framework churn (Mastra/LangGraph.js) | Rework | Thin adapters, pinned versions, ADRs |

## Out of Scope for v1
Writing to user projects, auto-install into original projects, LLM fine-tuning, multi-user hosted SaaS, IDE plugins.
