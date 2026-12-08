# Chronix — Product Requirements

Priority key: **P0** = required for first milestone · **P1** = required for v1 · **P2** = post-v1.

## 1. Functional Requirements

### 1.1 Local Workspace Intelligence
| ID | Requirement | Pri |
|----|-------------|-----|
| FR-WS-01 | User explicitly authorizes one or more workspace folders; nothing outside is readable. | P0 |
| FR-WS-02 | Filesystem access is strictly read-only; write attempts are rejected and audited. | P0 |
| FR-WS-03 | Index source, docs and config files; respect `.gitignore` and a Chronix ignore list. | P0 |
| FR-WS-04 | Detect languages, frameworks, package managers, entry points and manifests. | P0 |
| FR-WS-05 | Build a dependency graph (packages, versions, relationships) from manifests/lockfiles. | P0 |
| FR-WS-06 | Detect and exclude secrets files (`.env`, key files) from indexing by default. | P0 |
| FR-WS-07 | Incremental re-index on file changes (watch mode, read-only). | P1 |
| FR-WS-08 | Explain architecture, structure and potential issues with file-level citations. | P0 |

### 1.2 Idea Intelligence
| ID | Requirement | Pri |
|----|-------------|-----|
| FR-ID-01 | Accept a free-text idea; produce feasibility analysis, alternatives and prior art. | P1 |
| FR-ID-02 | Compare alternatives on shared criteria with evidence links. | P1 |
| FR-ID-03 | Link an idea to a workspace for stack-aware analysis (optional). | P1 |

### 1.3 Current Open-Source Research
| ID | Requirement | Pri |
|----|-------------|-----|
| FR-RS-01 | Every research run records search date/time **with timezone**, query and filters. | P0 |
| FR-RS-02 | Per repository record: URL, latest commit date, latest release date, last-updated, stars, forks, issue activity, license, dependency info, security findings, retrieval timestamp, source links. | P0 |
| FR-RS-03 | Display search time and repository update time separately. | P0 |
| FR-RS-04 | Freshness controls: 24h, 7d, 30d, 90d, custom range, most relevant regardless of date. | P0 |
| FR-RS-05 | Ranking combines relevance, freshness and quality; newest is never auto-ranked first. | P0 |
| FR-RS-06 | Fields that cannot be retrieved are shown as `unavailable`, never guessed. | P0 |
| FR-RS-07 | Repository comparison view (side-by-side). | P1 |
| FR-RS-08 | Compatibility analysis of candidates against the workspace stack. | P1 |

### 1.4 Recommendation Engine
| ID | Requirement | Pri |
|----|-------------|-----|
| FR-RC-01 | Recommendations cite evidence (sources, repo metadata, experiment results). | P0 |
| FR-RC-02 | Provide implementation plan as steps the user executes; Chronix never applies them. | P0 |
| FR-RC-03 | Retrieve relevant prior validated knowledge and failed experiences; check currency first. | P1 |

### 1.5 Chat
| ID | Requirement | Pri |
|----|-------------|-----|
| FR-CH-01 | Concise default response: direct answer, short explanation, recommendation, expandable evidence. | P0 |
| FR-CH-02 | Response sections: answer, explanation, approach, evidence/sources, evaluation, diagram, next steps. | P0 |
| FR-CH-03 | Streaming responses with live status of agent steps. | P0 |
| FR-CH-04 | Conversation history persisted locally. | P1 |

### 1.6 Visualization
| ID | Requirement | Pri |
|----|-------------|-----|
| FR-VZ-01 | Generate Mermaid for architecture, workflow, dependency and sequence diagrams. | P0 |
| FR-VZ-02 | Interactive graph renderer for explorable diagrams. | P1 |
| FR-VZ-03 | Every node/edge traces to analyzed evidence (file, manifest, or source). | P0 |
| FR-VZ-04 | Export diagrams as Mermaid source, SVG and PNG. | P1 |

### 1.7 Evaluation
| ID | Requirement | Pri |
|----|-------------|-----|
| FR-EV-01 | Evaluate: relevance, evidence, freshness, compatibility, security, completeness, execution. | P1 |
| FR-EV-02 | Show per-dimension result with its evidence; no single unexplained confidence percentage. | P1 |
| FR-EV-03 | Unevaluated dimensions show `not_evaluated`, not a default pass. | P1 |

### 1.8 Disposable Experimentation & Cleanup
| ID | Requirement | Pri |
|----|-------------|-----|
| FR-EX-01 | Run experiments only in isolated Docker environments, never in the original project. | P1 |
| FR-EX-02 | Original project is copied or mounted read-only into the sandbox. | P1 |
| FR-EX-03 | Experiment records: image, commands, exit codes, logs, test output, timing. | P1 |
| FR-EX-04 | Cleanup removes only resources labeled with the experiment ID and verifies removal. | P1 |
| FR-EX-05 | Cleanup status is `verified` only after post-checks pass. | P1 |
| FR-EX-06 | User approval required before each experiment starts. | P1 |

### 1.9 Learning & Memory
| ID | Requirement | Pri |
|----|-------------|-----|
| FR-LM-01 | Store validated findings with provenance, version, timestamps, confidence basis, revalidation rule. | P1 |
| FR-LM-02 | Store failed experiments as failed experience; never promote to validated. | P1 |
| FR-LM-03 | Retrieve memory for similar tasks; flag stale entries and revalidate before reuse. | P1 |
| FR-LM-04 | Never store credentials or secrets. | P0 |
| FR-LM-05 | User can view, edit, expire and delete memory records. | P1 |

### 1.10 Dashboard Pages
Intelligence Chat (P0) · Workspace Explorer (P0) · Research Explorer (P0) · Idea Intelligence (P1) · Agent Center (P1) · Evaluation Center (P1) · Memory & Learning (P1) · Security & Audit (P1) · Settings (P0).

### 1.11 LLM & Integrations
| ID | Requirement | Pri |
|----|-------------|-----|
| FR-LL-01 | Provider abstraction with fallback chain (see `LLM_ROUTER.md`). | P0 |
| FR-LL-02 | GitHub integration read-only (see `GITHUB_INTEGRATION.md`). | P0 |
| FR-LL-03 | MCP connection management in Settings. | P2 |

## 2. Non-Functional Requirements

| ID | Category | Requirement |
|----|----------|-------------|
| NFR-01 | **Safety** | Zero writes to authorized workspace paths; enforced by OS/container read-only mounts and verified by tests. |
| NFR-02 | **Privacy** | Source code stays local by default. Any content sent to an external LLM follows the user's configured policy and is logged. |
| NFR-03 | **Integrity** | No fabricated repositories, versions, timestamps, or test results. Unverifiable data is marked `unavailable`. |
| NFR-04 | **Performance** | First chat token < 3 s (excluding network research). Index 100k LOC workspace in < 2 min on a typical laptop (target; validate in benchmarks). |
| NFR-05 | **Responsiveness** | Long tasks stream progress events; UI never blocks. |
| NFR-06 | **Reliability** | Agent failures are bounded by retries and surfaced; no silent partial results. |
| NFR-07 | **Observability** | Structured logs, trace IDs per task, audit events for every permission-relevant action. |
| NFR-08 | **Auditability** | Immutable, append-only audit log of reads, network calls, experiments and cleanups. |
| NFR-09 | **Portability** | Runs on macOS, Linux, Windows (WSL2 for Docker features). |
| NFR-10 | **Accessibility** | WCAG 2.1 AA for dashboard; diagrams have text alternatives. |
| NFR-11 | **Rate-limit resilience** | Respect GitHub rate limits, back off, cache conditional requests. |
| NFR-12 | **Determinism of evidence** | Every cited claim is reproducible from stored evidence snapshot. |
| NFR-13 | **Maintainability** | TypeScript strict mode; contract-tested APIs (JSON Schema in `/contracts`). |
| NFR-14 | **Extensibility** | New agents, tools and providers added without core changes. |

## 3. Constraints
- Stack: Node.js + TypeScript, Next.js, Hono, Mastra, LangGraph.js, SQLite, PostgreSQL + pgvector, Redis, Docker.
- Decisions by user; Chronix recommends and never applies.

## 4. Acceptance Criteria (First Milestone)
1. Authorize a folder → index completes → architecture summary with file citations.
2. Chat answer includes direct answer + expandable evidence + Mermaid diagram.
3. Research report shows search timestamp (with timezone) and per-repo update timestamps, separately.
4. Audit log proves no write operations occurred on the workspace.
