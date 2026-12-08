# Chronix — Workflow Design

## 1. Master Workflow

```mermaid
flowchart TD
  A([User message]) --> B[Intent classification]
  B --> C{Intent}
  C -- Understand project --> W1[Workspace analysis flow]
  C -- Find library / approach --> W2[Research & recommend flow]
  C -- Evaluate idea --> W3[Idea intelligence flow]
  C -- Test dependency --> W4[Experiment flow]
  C -- Memory question --> W5[Memory flow]
  W1 --> Z[Compose concise response]
  W2 --> Z
  W3 --> Z
  W4 --> Z
  W5 --> Z
  Z --> L[Learning flow]
  L --> END([Done])
```

## 2. Workspace Analysis Flow
1. User authorizes folder → permission recorded (audit).
2. FS Gateway mounts read-only; ignore rules applied; secrets files excluded.
3. Indexer: detect stack → parse manifests → chunk → build dependency graph → store metadata.
4. Workspace Agent answers using retrieval over chunks, citing files.
5. Visualization Agent produces architecture / dependency diagram from the graph.

```mermaid
flowchart LR
  A[Authorize folder] --> B[Read-only mount]
  B --> C[Scan + ignore rules]
  C --> D[Detect stack & manifests]
  D --> E[Parse dependency graph]
  E --> F[Chunk + embed]
  F --> G[(SQLite + pgvector)]
  G --> H[Answer with citations]
```

## 3. Research & Recommend Flow
```mermaid
flowchart TD
  S([Request]) --> M[Memory lookup]
  M --> Q{Current validated knowledge?}
  Q -- yes --> U[Use it + cite last_verified]
  Q -- stale --> RV[Revalidate via research]
  Q -- none --> RS
  RV --> RS[Record search timestamp + query + filters]
  RS --> GH[GitHub discovery]
  GH --> ENR[Enrich: commits, releases, license, deps, security]
  ENR --> RK[Hybrid ranking: relevance + freshness + quality]
  RK --> CP[Compatibility vs workspace]
  CP --> RC[Recommendation]
  RC --> EVAL[Evaluation records]
  U --> EVAL
  EVAL --> OUT([Response + diagram + next steps])
```

**Decision rules**
- Freshness filter applies to *repository activity*, not to relevance alone.
- Candidates with unavailable license → flagged `license: unavailable`; compatibility cannot pass.
- Fewer than N verified candidates → say so; do not pad with unverified ones.

## 4. Experiment Flow
```mermaid
flowchart TD
  A[Recommendation ready] --> B{User approves experiment?}
  B -- no --> X([Skip; Execution = not_evaluated])
  B -- yes --> C[Create labeled sandbox: experiment_id]
  C --> D[Copy workspace snapshot read-only source]
  D --> E[Install candidate in sandbox]
  E --> F[Run approved tests]
  F --> G[Capture logs, exit codes, results]
  G --> H[Cleanup: remove labeled resources]
  H --> I{Post-check passes?}
  I -- yes --> J[cleanup_status = verified]
  I -- no --> K[cleanup_status = failed; alert + manual steps]
  J --> L[Execution evaluation]
  K --> L
```

## 5. Learning Flow
```mermaid
flowchart TD
  A[Task complete] --> B[Collect evidence + execution data]
  B --> C{Evidence reliable?}
  C -- no --> U[Store as unresolved / failed experience]
  C -- yes --> D{Experiment passed?}
  D -- failed --> F[Store failed experience with reason]
  D -- passed or documented --> E[Extract reusable finding]
  E --> G[Attach source, timestamp, versions, revalidation rule]
  G --> H[Secret scan]
  H --> I[(Long-term memory)]
```

## 6. Memory Retrieval & Currency Check
1. Hybrid retrieval for similar tasks.
2. For each hit: compare recorded framework/library versions with current; check `revalidate_after`.
3. Outcome: `current` → reuse with citation · `stale` → revalidate · `conflicting` → surface both · `failed` → warn.

## 7. Error and Cancellation Paths
| Event | Behavior |
|-------|----------|
| GitHub rate-limited | Back off using reset headers; surface partial results with `partial: true` |
| LLM provider down | Router fallback; if exhausted, return evidence-only response |
| User cancels | Cancel graph, cleanup sandboxes, verify, audit |
| Sandbox failure | Record failed experience; run cleanup; do not retry blindly |

## 8. Response Composition
Order: **Direct answer → Short explanation → Recommended approach → Evidence & sources → Evaluation → Diagram (if useful) → Next steps.** Evidence and technical details are collapsed by default.
