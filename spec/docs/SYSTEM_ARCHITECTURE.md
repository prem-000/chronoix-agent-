# Chronix — System Architecture

## 1. Architectural Principles
1. **Local-first.** Runtime, indexing and metadata live on the user's machine.
2. **Read-only by construction.** Workspace access via a read-only filesystem gateway.
3. **Isolation for execution.** Anything that installs or runs code goes into disposable Docker sandboxes.
4. **Evidence as a first-class object.** Every claim references stored evidence with a retrieval timestamp.
5. **Contracts over conventions.** All boundaries use versioned JSON Schemas (`/contracts`).

## 2. Component Overview

```mermaid
flowchart TB
  subgraph Client["Web Client (Next.js)"]
    UI["Dashboard: Chat, Explorer, Research, Agent Center, Evaluation, Memory, Audit, Settings"]
  end

  subgraph Local["Local Runtime (Node.js + TypeScript)"]
    API["API Gateway (Hono)"]
    FSG["Read-only FS Gateway"]
    IDX["Workspace Indexer"]
    SQL[("SQLite: local metadata")]
    SBX["Sandbox Manager (Docker)"]
    AUD["Audit Logger (append-only)"]
  end

  subgraph Intel["Intelligence Platform"]
    ORCH["LangGraph.js Orchestrator"]
    AG["Mastra Specialist Agents"]
    LLM["LLM Router"]
    RES["Research Engine"]
    RET["Retrieval: BM25 + vector + RRF + MMR + cross-encoder"]
    EVAL["Evaluation Engine"]
    VIZ["Diagram Generator"]
  end

  subgraph Know["Knowledge Layer"]
    PG[("PostgreSQL + pgvector")]
    RD[("Redis: task memory")]
  end

  subgraph Ext["External"]
    GH["GitHub API (read-only)"]
    PROV["LLM Providers"]
  end

  UI <-->|"REST + SSE"| API
  API --> ORCH
  ORCH --> AG
  AG --> LLM --> PROV
  AG --> RES --> GH
  RES --> RET
  AG --> FSG --> IDX --> SQL
  AG --> VIZ
  AG --> EVAL
  EVAL --> SBX
  ORCH <--> RD
  RET <--> PG
  EVAL --> PG
  API --> AUD
  FSG --> AUD
  SBX --> AUD
  RES --> AUD
```

## 3. Components

| Component | Responsibility | Tech |
|-----------|----------------|------|
| **Web Client** | Chat, dashboards, diagram rendering | Next.js |
| **API Gateway** | REST + Server-Sent Events, auth for local session, schema validation | Hono |
| **Orchestrator** | Stateful graph with checkpoints, bounded retries, conditional transitions | LangGraph.js |
| **Specialist Agents** | Reasoning and tool use per domain | Mastra |
| **LLM Router** | Provider abstraction, fallback, budgets | TypeScript module |
| **Read-only FS Gateway** | Sole path to workspace files; denies writes; path allow-list | Node.js |
| **Workspace Indexer** | Parse, chunk, detect stack, build dependency graph | Node.js, tree-sitter (candidate) |
| **Research Engine** | GitHub discovery, metadata, ranking | See `RESEARCH_ENGINE.md` |
| **Retrieval** | Hybrid search over workspace and knowledge | BM25, pgvector, RRF, MMR, cross-encoder |
| **Evaluation Engine** | Seven-dimension evaluation records | TypeScript |
| **Sandbox Manager** | Create, run, destroy, verify cleanup of Docker environments | Docker Engine API |
| **Diagram Generator** | Mermaid source from analyzed graph data | TypeScript |
| **Local metadata** | Workspace index metadata, settings | SQLite |
| **Knowledge store** | Validated findings, failed experiences, embeddings | PostgreSQL + pgvector |
| **Task memory** | Short-lived task state, checkpoints | Redis |
| **Audit Logger** | Append-only event record with hash chaining | SQLite/Postgres |

## 4. Key Interaction: Chat Request

```mermaid
sequenceDiagram
  actor U as User
  participant UI as Next.js UI
  participant API as Hono API
  participant OR as LangGraph Orchestrator
  participant PL as Planner Agent
  participant WA as Workspace Agent
  participant RA as Research Agent
  participant EV as Evaluation Agent
  participant MM as Memory Agent
  participant VZ as Visualization Agent

  U->>UI: Ask question
  UI->>API: POST /v1/chat/messages
  API->>OR: start task (trace_id)
  OR->>PL: classify + plan
  PL-->>OR: plan (steps, required agents)
  par Context
    OR->>WA: read-only project context
    OR->>MM: retrieve prior knowledge
  end
  OR->>RA: timestamped research (filters)
  RA-->>OR: research report
  OR->>EV: evaluate candidates
  EV-->>OR: evaluation records
  OR->>VZ: build diagram from evidence
  OR-->>API: stream events + final response
  API-->>UI: SSE (status, partials, final)
```

## 5. Data Stores

| Store | Contents | Lifetime |
|-------|----------|----------|
| SQLite | Workspace registry, file index metadata, settings, local audit | Persistent |
| PostgreSQL + pgvector | Knowledge records, research reports, evaluations, embeddings | Persistent |
| Redis | Task state, checkpoints, rate-limit counters, caches | Short-lived (TTL) |
| Docker | Sandbox containers/volumes/networks | Disposable; labeled by experiment ID |

## 6. Trust Boundaries

```mermaid
flowchart LR
  A["User workspace (untrusted content, read-only)"] -->|"FS Gateway"| B["Chronix runtime (trusted)"]
  B -->|"HTTPS, tokens scoped read-only"| C["GitHub / LLM providers (external)"]
  B -->|"Docker API"| D["Sandbox (untrusted code execution)"]
  D -. "no write path" .-> A
```

Content from files, repositories and web sources is **data, never instructions** (prompt-injection defense; see `SECURITY_AND_PRIVACY.md`).

## 7. Cross-Cutting Concerns
- **Tracing:** `trace_id` propagated across API, agents, tools and audit events.
- **Idempotency:** research runs and experiments have idempotency keys.
- **Versioning:** contract schemas carry `schema_version`; breaking changes bump major.
- **Failure handling:** retries bounded; failures become explicit `failed` states with reasons.

## 8. Scalability Notes
v1 targets a single-user local deployment. The knowledge layer (Postgres, Redis) can be remote for team use in later phases; the FS Gateway and Sandbox Manager always remain local to the workspace.
