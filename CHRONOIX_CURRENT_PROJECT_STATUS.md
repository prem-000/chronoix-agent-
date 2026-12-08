# Chronioix — Current Project Completion Assessment

**Repository:** `C:\Users\ADMIN\python\chronoix`  
**Assessment Date:** 2026-12-08  
**Node.js Runtime Verified:** `v20.20.2`

---

## 1. Executive Summary

Chronioix has a **solid, working core execution, security, orchestration, GitHub research, and LLM-driven autonomous Python CLI coding platform**, backed by schema-validated contracts, SQLite persistence, hash-chained audit logging, reconnectable SSE streaming, and a Next.js 15 dashboard.

However, Chronioix is **not yet complete as the intended dual-mode planning/research/verification product**:
- **Strongest areas (`COMPLETE`):** OpenCode CLI (`opencode/big-pickle`) integration and `LLMRouter`, read-only GitHub research & compatibility ranking, Phase 14.3 LLM-driven autonomous Python CLI coding with Sphinx/Cog documentation rendering and 3-attempt repair, evidence-backed completion validation, and Chronix's own unit/integration/security test suites.
- **Primary product gaps:**
  1. **Mode A (New project idea)** is not wired end-to-end: without a workspace or explicit GitHub keywords, `PlannerAgent` emits a skipped `Check workspace context` step and `ChronixOrchestrator` returns a prompt asking to attach a workspace instead of researching technologies, planning architecture/business logic/testing, and producing evaluated Markdown documents.
  2. **Mode B (Existing local project + issue)** requires explicit `workspaceId` selection (no project-name resolution from natural-language prompts) and uses read-only inspection only (`WorkspaceAgent`), because `IsolatedProjectRunner` is not wired into `ChronixOrchestrator` to run isolated local-project dependency/test/verification checks.
  3. **Missing domain analyzers:** Business logic analysis, target-project vulnerability scanning (SAST/CVE), UI/UX/performance verification (Lighthouse/Playwright), and structured Markdown report generation/evaluation are not implemented.
  4. **Dashboard observability gap:** `ExecutionPlan.tsx` defines `codingSummary`, `modelInvocations`, and `executionRecords` props, but `WorkspaceInsights.tsx` does not pass them from `AppShell.tsx`.

---

## 2. Overall Project Completion Assessment

### Weighting Method
Each of the 15 evaluated capabilities is weighted equally (`1.0` point each, total `15.0` points):
- `COMPLETE` = `1.0`
- `PARTIAL` = `0.5`
- `NOT VERIFIED` = `0.25`
- `NOT IMPLEMENTED` / `BLOCKED` = `0.0`

| # | Capability | Status | Score |
| --- | --- | --- | --- |
| 1 | LLM provider integration & Big Pickle execution | `COMPLETE` | 1.0 |
| 2 | Planning Agent & task generation | `PARTIAL` | 0.5 |
| 3 | Central Orchestrator & agent coordination | `PARTIAL` | 0.5 |
| 4 | Workspace discovery & project understanding | `PARTIAL` | 0.5 |
| 5 | GitHub repository research & evaluation | `COMPLETE` | 1.0 |
| 6 | Dependency discovery & installation | `PARTIAL` | 0.5 |
| 7 | Autonomous coding & patch repair (Phase 14.3) | `COMPLETE` | 1.0 |
| 8 | Multi-language support | `PARTIAL` | 0.5 |
| 9 | Business logic analysis | `NOT IMPLEMENTED` | 0.0 |
| 10 | Functional, unit & integration testing | `COMPLETE` | 1.0 |
| 11 | Security & vulnerability analysis | `PARTIAL` | 0.5 |
| 12 | UI/UX & performance verification | `NOT IMPLEMENTED` | 0.0 |
| 13 | Markdown generation & documentation evaluation | `PARTIAL` | 0.5 |
| 14 | Evidence collection & completion validation | `COMPLETE` | 1.0 |
| 15 | Dashboard, live execution tracking & reporting | `PARTIAL` | 0.5 |
| **Total** | **15 Capabilities** | **5 Complete / 8 Partial / 2 Not Implemented** | **9.0 / 15.0 (60.0%)** |

> **Note on existing documentation vs. code reality:** Several docs under `docs/` (e.g., `docs/KNOWN_LIMITATIONS.md`, `docs/PHASE_9_INTEGRATION_REPORT.md`) are stale—they still state `opencode` is not installed and that `next build` fails with `EPERM` on `.next/trace`. In reality, `opencode/big-pickle` is installed and verified live, and `next build` is isolated to `.next-prod` via `apps/dashboard/next.config.mjs`.

---

## 3. Implemented Capabilities (`COMPLETE`)

### 1. LLM Provider Integration & Big Pickle Execution — `COMPLETE`
- **Files:** `src/llm/providers/opencodeCli.provider.ts`, `src/llm/providers/bigPickle.config.ts`, `src/llm/providers/openaiCompatible.provider.ts`, `src/llm/router/llmRouter.ts`, `src/llm/router/errorClassifier.ts`
- **Implementation:** `OpenCodeCliProvider` (`opencode/big-pickle`), `OpenAICompatibleProvider`, `LLMRouter` with `executionMode` (`auto`, `opencode_cli`, `direct_api`), streaming, timeout/abort handling, secret redaction (`redactCliSensitiveText`), and non-fallback on auth errors in `opencode_cli` mode.
- **Verification:** `tests/phase9.opencode.mocked.test.ts` (10 tests), `tests/phase9.opencode.real.test.ts` (2 live tests), `tests/phase11.research.real.test.ts`, and `tests/phase14.llm-coding.real.test.ts`.

### 5. GitHub Repository Research & Evaluation — `COMPLETE`
- **Files:** `src/github/auth/githubAuth.ts`, `src/github/client/githubClient.ts`, `src/research/researchService.ts`, `src/research/compatibility/compatibilityAnalyzer.ts`, `src/research/freshness/freshnessAnalyzer.ts`, `src/research/ranking/rankingEngine.ts`, `src/research/evidence/evidenceValidator.ts`, `src/research/suitabilityGate.ts`
- **Implementation:** `.env`-backed `GITHUB_TOKEN` auth, SSRF-guarded read-only GitHub client, repository search, manifest/README/file inspection, freshness & compatibility scoring, strict CLI suitability gate (`evaluateRepositorySuitability`), and Big Pickle synthesis (`LLMRouter`).
- **Verification:** `tests/phase4.research.test.ts`, `tests/phase11.research.real.test.ts`, `tests/phase13.completion.test.ts`.

### 7. Autonomous Coding & Patch Repair (Phase 14.3) — `COMPLETE`
- **Files:** `src/agents/coding/codingAgent.ts`, `src/agents/coding/patchManager.ts`, `src/orchestration/completionValidator.ts` (`validateCodingTaskCompletion`)
- **Implementation:** Isolated temp clone, venv creation & editable install, baseline `pytest -q`, upstream Python + Cog/RST inspection, Big Pickle JSON unified-diff generation (`LLMRouter`), path-safety validation (no absolute/traversal/`.git`/`.venv`/`chronix_ext` edits), snapshot + rollback, up to 3 repair attempts, `python -m cogapp -r docs/cli-reference.rst`, Sphinx HTML build + `validateRenderedCliDocumentation`, full upstream `pytest -q`, installed CLI verification, temp cleanup, and workspace tree-hash integrity check.
- **Verification:** `tests/phase14.llm-coding.test.ts` (18 tests) and `tests/phase14.llm-coding.real.test.ts` (live `simonw/sqlite-utils` run).

### 10. Functional, Unit & Integration Testing — `COMPLETE`
- **Files:** `tests/*.test.ts` (22 root test files), `apps/dashboard/tests/*.test.tsx` (7 dashboard test files), `scripts/validate-contracts.ts`
- **Implementation:** Full Vitest unit, integration, security, concurrency, stability, SSE, and live Big Pickle test suites, plus JSON schema contract validation.
- **Verification:** Root `npm test` (`22` files, `117` passed, `1` opt-in skipped) and dashboard `vitest run` (`7` files, `27/27` passed).

### 14. Evidence Collection & Completion Validation — `COMPLETE`
- **Files:** `src/events/eventStore.ts`, `src/audit/auditLogger.ts`, `src/orchestration/completionValidator.ts` (`validatePlanCompletion`, `validateCodingTaskCompletion`), `src/research/evidence/evidenceValidator.ts`
- **Implementation:** Hash-chained audit log, durable SQLite `events` store with replay, per-step evidence reference checks (`not_verified` when empty), and strict rejection of skipped/failed/blocked executable steps.
- **Verification:** `tests/phase3.orchestration.test.ts`, `tests/phase10.reliability.test.ts`, `tests/phase13.completion.test.ts`, `tests/phase14.llm-coding.test.ts`.

---

## 4. Partially Implemented Capabilities (`PARTIAL`)

### 2. Planning Agent & Task Generation — `PARTIAL`
- **Files:** `src/agents/planner/plannerAgent.ts`
- **Implemented:** Hybrid `PlannerAgent.createPlan` with `plan.schema.json` validation, optional LLM decomposition via `LLMRouter`, `InvalidAgentAssignmentError` guard, and deterministic fallback (`buildDeterministicSteps`).
- **Missing/Gaps:** `isResearchRequest` only triggers `research` on explicit GitHub/open-source/repo keywords; `workspaceId === null` without those keywords emits a `planner` no-op step (`Check workspace context`) that is later skipped. No planning flow exists for Mode A ideation or Mode B local-project isolated verification.

### 3. Central Orchestrator & Agent Coordination — `PARTIAL`
- **Files:** `src/orchestration/orchestrator.ts`, `src/index.ts`, `scripts/dev.ts`
- **Implemented:** LangGraph `StateGraph` (`loadConversation` -> `generatePlan` -> `executeWorkspaceTasks` -> `synthesizeResponse` -> `persistConversation`), bounded worker pool (`maxConcurrentExecutions`) with FIFO queueing (no per-account 3-run cap), `recoverInterruptedRuns()`, `drain()`, and `cancelRun()`.
- **Missing/Gaps:** `IsolatedProjectRunner`, `LearningService`, `RedisCheckpointSaver` (defaults to `MemorySaver`), and `AgentWorker` are not wired into `ChronixOrchestrator` or `src/index.ts`.

### 4. Workspace Discovery & Project Understanding — `PARTIAL`
- **Files:** `src/fs/readOnlyFsGateway.ts`, `src/workspace/workspaceService.ts`, `src/intelligence/workspaceIndexer.ts`, `src/intelligence/stackDetector.ts`, `src/intelligence/manifestParser.ts`, `src/intelligence/dependencyGraph.ts`, `src/intelligence/architectureAnalyzer.ts`, `src/agents/workspace/workspaceAgent.ts`
- **Implemented:** Read-only filesystem gateway (symlink/traversal/secret protection), workspace indexing, lexical chunk search, architecture & dependency graph analysis.
- **Missing/Gaps:** Requires explicit `workspaceId` on conversation/run; does not resolve a local project name mentioned in chat (`userRequest`) against `workspaces.list()`.

### 6. Dependency Discovery & Installation — `PARTIAL`
- **Files:** `src/intelligence/manifestParser.ts`, `src/execution/executionService.ts`, `src/execution/isolatedProjectRunner.ts`
- **Implemented:** Parses JS/TS (`package.json`, `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`) and Python (`requirements.txt`, `pyproject.toml`); `ExecutionService` and `IsolatedProjectRunner` install Python/Node dependencies in isolated temp directories.
- **Missing/Gaps:** `IsolatedProjectRunner` is not connected to `ChronixOrchestrator` for Mode B local-project verification; Rust/Go/Java manifests are detected in `stackDetector.ts` but not parsed in `manifestParser.ts`.

### 8. Multi-Language Support — `PARTIAL`
- **Files:** `src/intelligence/stackDetector.ts`, `src/intelligence/manifestParser.ts`, `src/execution/isolatedProjectRunner.ts`, `src/agents/coding/codingAgent.ts`
- **Implemented:** `stackDetector.ts` detects JS/TS, Python, Rust, Go, Java, Kotlin/Java; `IsolatedProjectRunner` runs Node/TS (`npm`, `tsc`, `vitest`); `AutonomousCodingAgent` runs Python (`.venv`, `pytest`, Sphinx/Cog).
- **Missing/Gaps:** `AutonomousCodingAgent` is Python-only; `manifestParser.ts` only parses JS/TS and Python; Go/Rust/Java execution runners do not exist.

### 11. Security & Vulnerability Analysis — `PARTIAL`
- **Files:** `src/security/*`, `src/evaluation/evaluators/securityEvaluator.ts`, `tests/phase1.security.test.ts`, `tests/phase7.production.test.ts`
- **Implemented:** Chronix's own runtime security (scrypt+HMAC sessions, RBAC, AES-256-GCM `KeyRing`, CSRF/SSRF/XSS/SQLi protection, read-only gateway checks).
- **Missing/Gaps:** No target-project vulnerability analysis (no SAST, CVE/OSV lookup, `npm audit`/`pip-audit`, or target-repo secret scanner).

### 13. Markdown Generation & Documentation Evaluation — `PARTIAL`
- **Files:** `src/agents/coding/codingAgent.ts` (`validateRenderedCliDocumentation`), `src/diagrams/exporters/*`
- **Implemented:** Phase 14.3 Sphinx/Cog RST generation & rendered HTML validation; Mermaid/SVG diagram export.
- **Missing/Gaps:** No structured Markdown generator/exporter (PRD, architecture, business logic, testing specs, Mode B issue reports) and no evaluator for Markdown documentation quality/completeness.

### 15. Dashboard, Live Execution Tracking & Reporting — `PARTIAL`
- **Files:** `apps/dashboard/src/components/layout/AppShell.tsx`, `apps/dashboard/src/components/chat/WorkspaceInsights.tsx`, `apps/dashboard/src/components/planning/ExecutionPlan.tsx`, `apps/dashboard/src/lib/event-stream.ts`, `apps/dashboard/src/app/api/chronix/[...path]/route.ts`, `apps/dashboard/next.config.mjs`
- **Implemented:** Next.js 15 UI with live SSE streaming (`Last-Event-ID` reconnect, UTF-8/frame parsing, deduplication, 15s keepalives, Stop cancellation, partial response preservation, isolated `.next-prod` build).
- **Missing/Gaps:** `WorkspaceInsights.tsx:48` only passes `plan`, `agentRecords`, and `hideHeading` to `ExecutionPlan`—`codingSummary`, `modelInvocations`, and `executionRecords` are never wired from `AppShell.tsx`.

---

## 5. Missing Capabilities (`NOT IMPLEMENTED`)

### 9. Business Logic Analysis — `NOT IMPLEMENTED`
- No module or agent analyzes domain rules, business workflows, state transitions, invariants, or user-story requirements in either Mode A or Mode B.

### 12. UI/UX & Performance Verification — `NOT IMPLEMENTED`
- No Lighthouse, Core Web Vitals, Playwright accessibility/WCAG audit, UI/UX verification, or target-application performance profiling exists. (`scripts/load-test.k6.js` only load-tests Chronix's own HTTP API.)

---

## 6. Phase 14.3 Verification Evidence

Verified in `tests/phase14.llm-coding.real.test.ts` against `https://github.com/simonw/sqlite-utils.git` using `opencode/big-pickle`:
- **Big Pickle Invocations:** `exec_01M98R66M45HM3K6G20HBSDWV7`, `exec_01M98R8AHFJB5YMWNXXVJY2MR5`, `exec_01M98R916X7G6SAV7YJJ2DAAZA` (`status: succeeded`).
- **Repair Loop:** Attempt 1 failed (`Unified diff context mismatch at source line 3060`); Attempt 2 succeeded (`status: completed`, 3-attempt limit preserved).
- **Upstream Changes:** `sqlite_utils/cli.py` (`@cli.command() def chronix_info()`), `tests/test_chronix_info.py`, `docs/cli-reference.rst` (regenerated via `python -m cogapp -r docs/cli-reference.rst`), `docs/cli.rst` (visible `chronix-info` heading, prose description, `.. code-block:: bash` example—no RST comments/raw directives).
- **Sphinx Rendered Output:** `docs/_build/chronix-html/cli.html` verified with `hierarchy: ["index", "cli", "chronix-info"]`, `h2` heading, prose, and example.
- **Baseline & Final Pytest:** Baseline `1628 passed, 20 skipped` (exit `0`); Final `1632 passed, 20 skipped` (exit `0`).
- **Installed CLI:** `sqlite-utils.exe chronix-info` exited `0` with exact stdout `{"tool":"sqlite-utils","chronix":"verified"}`.
- **Cleanup & Integrity:** Temp dir deleted and verified absent; `workspace_tree_hash_before === workspace_tree_hash_after === 3089feae19896002fc417025bd75fb577dc77b14eb29c10877fbe978e8deeea5`.

---

## 7. Mode A — New-Project Idea Status (`PARTIAL` / Mostly Missing)

| Stage | Status | Evidence / Gap |
| --- | --- | --- |
| Idea intake without workspace | `PARTIAL` | `PlannerAgent` & `Orchestrator` accept `workspaceId: null`, but default to skipped `Check workspace context` unless explicit GitHub keywords appear. |
| Technology & GitHub research | `COMPLETE` (when triggered) | `ResearchService` searches GitHub and scores compatibility/freshness, but requires explicit trigger keywords. |
| Dependency evaluation | `PARTIAL` | Works for existing workspace manifests; no greenfield dependency comparison matrix for Mode A. |
| Architecture / business logic / requirements / test planning | `NOT IMPLEMENTED` | No dedicated Mode A planning schemas, business-logic analyzer, or architecture spec generator. |
| Evaluated Markdown deliverables | `NOT IMPLEMENTED` | Only plain chat synthesis (`synthesizeResponse`) and Mermaid/SVG diagrams exist. |

---

## 8. Mode B — Existing Local Project + Issue Status (`PARTIAL`)

| Stage | Status | Evidence / Gap |
| --- | --- | --- |
| Discover project by name from authorized workspaces | `NOT IMPLEMENTED` | `orchestrator.ts:384-385` only checks `input.workspaceId ?? conversation.workspace_id`; no natural-language project-name lookup against `workspaces.list()`. |
| Read-only project understanding | `COMPLETE` | `ReadOnlyFsGateway`, `WorkspaceIndexer`, `stackDetector`, `manifestParser`, `dependencyGraph`, `WorkspaceAgent` never modify target files. |
| Research relevant external tools | `PARTIAL` | Only runs if `isResearchRequest(userRequest)` matches GitHub/repo keywords. |
| Safe isolated dependency install & check execution | `PARTIAL` | `IsolatedProjectRunner` (`src/execution/isolatedProjectRunner.ts`) exists for Node/TS in unit tests, but is **not wired** into `ChronixOrchestrator` or `WorkspaceAgent` for Mode B local projects. |
| Evidence-backed Markdown issue reports | `NOT IMPLEMENTED` | Responses are plain chat messages; no structured Markdown report artifact generation or evaluation. |

---

## 9. Agent and Orchestration Architecture

```text
Dashboard (Next.js 15 :3000)
  ├─ /api/chronix/[...path] proxy (SSE passthrough + Bearer auth)
  └─ Hono API Server (:3001, src/api/server.ts)
       └─ ChronixOrchestrator (src/orchestration/orchestrator.ts)
            ├─ Bounded worker pool (maxConcurrentExecutions) + SQLite runs/plans + recoverInterruptedRuns()
            ├─ PlannerAgent (src/agents/planner/plannerAgent.ts)
            ├─ WorkspaceAgent (read-only tools -> ReadOnlyFsGateway + WorkspaceIndexer)
            ├─ ResearchService (GitHubReadOnlyClient + Compatibility/Freshness/Ranking + LLMRouter)
            ├─ AutonomousCodingAgent (isolated temp clone -> venv -> Big Pickle -> repair -> pytest -> Cog/Sphinx)
            ├─ DiagramService (ELK + Mermaid + SVG)
            └─ CompletionValidator (validatePlanCompletion + validateCodingTaskCompletion)

Standalone / Unwired Modules:
  ├─ IsolatedProjectRunner (src/execution/isolatedProjectRunner.ts) — not called by Orchestrator
  ├─ AgentWorker (src/execution/workers/agentWorker.ts) — not started in src/index.ts
  ├─ RedisCheckpointSaver (src/orchestration/checkpoints/redisCheckpointSaver.ts) — not passed to Orchestrator
  └─ LearningService (src/learning/learningService.ts) — REST API only, not integrated into Orchestrator
```

---

## 10. Test and Build Results

### Fresh Safe Verification (Executed 2026-12-08, Node.js `v20.20.2`)
- `npm run contracts:validate`: **PASS** (exit code `0`) — all schemas compiled, all valid/invalid contract examples verified.
- `npm run typecheck` (`tsc --noEmit`): **PASS** (exit code `0`).
- `npm run build` (`tsc -p tsconfig.json`): **PASS** (exit code `0`).
- `npx vitest run --exclude tests/phase11.research.real.test.ts --exclude tests/phase14.llm-coding.real.test.ts`: **PASS** (exit code `0` — `20` test files passed, `115` tests passed, `1` opt-in `CHRONIX_REAL_CLONE_TEST` skipped in `tests/phase12.autonomous.test.ts`).
- `apps/dashboard` `npm run typecheck`: **PASS** (exit code `0`).
- `apps/dashboard` `npm run test` (`vitest run`): **PASS** (exit code `0` — `7` test files passed, `27/27` tests passed).

### Prior Full Suite & Dashboard Build Reference (Verified 2026-12-07)
- Full `npm test` (including live `phase11.research.real.test.ts` and `phase14.llm-coding.real.test.ts`): **PASS** (exit code `0` — `22` files passed, `117` passed, `1` opt-in skipped).
- `apps/dashboard` `npm run build` (`next build` into `.next-prod`): **PASS** (exit code `0`).

---

## 11. Technical Debt & Architectural Problems

1. **Product mode mismatch in `PlannerAgent` & `ChronixOrchestrator`:** Mode A (no workspace) short-circuits unless explicit GitHub keywords are present, and Mode B local verification is not wired to `IsolatedProjectRunner`.
2. **Disconnected infrastructure modules:** `IsolatedProjectRunner`, `LearningService`, `RedisCheckpointSaver`, and `AgentWorker` exist as tested islands rather than integrated parts of `ChronixOrchestrator`.
3. **Dashboard props gap:** `WorkspaceInsights.tsx:48` omits `codingSummary`, `modelInvocations`, and `executionRecords` when rendering `ExecutionPlan`.
4. **Stale documentation in `docs/`:** `KNOWN_LIMITATIONS.md` and `PHASE_9_INTEGRATION_REPORT.md` contradict the current verified OpenCode Big Pickle and `.next-prod` build state.
5. **Non-Python/Node manifest blind spots:** `manifestParser.ts` ignores Rust/Go/Java manifests even though `stackDetector.ts` detects them.
6. **`tsconfig.json` side-effect in dashboard:** `next build` appended `.next-prod/types/**/*.ts` to `apps/dashboard/tsconfig.json`.

---

## 12. Exact Files & Modules Requiring Future Work

- `src/agents/planner/plannerAgent.ts` — Add Mode A (greenfield planning + tech research) and Mode B (local-project verification) step generation.
- `src/orchestration/orchestrator.ts` — Add workspace-name resolution from `userRequest`, Mode A ideation/Markdown pipeline, and Mode B isolated verification via `IsolatedProjectRunner`.
- `src/execution/isolatedProjectRunner.ts` — Extend beyond Node/TS to Python/Go/Rust verification checks and wire into `ChronixOrchestrator`.
- `src/intelligence/manifestParser.ts` — Add `Cargo.toml`, `go.mod`, `pom.xml` / Gradle parsing.
- `src/intelligence/` & `src/evaluation/evaluators/` — Add business-logic analyzer, target-project security/CVE scanner, UI/UX/performance verifier, and Markdown report evaluator.
- `apps/dashboard/src/components/layout/AppShell.tsx` & `apps/dashboard/src/components/chat/WorkspaceInsights.tsx` — Pass `codingSummary`, `modelInvocations`, and `executionRecords` to `ExecutionPlan.tsx`, plus Markdown report viewer/export.
- `docs/KNOWN_LIMITATIONS.md` & `docs/PHASE_9_INTEGRATION_REPORT.md` — Update stale status claims.

---

## 13. Recommended Development Roadmap

1. **P0 — Mode B Local Project Resolution & Isolated Verification:** Resolve authorized workspaces by name from chat prompts and wire `IsolatedProjectRunner` into `ChronixOrchestrator` for read-only verification without modifying user source code.
2. **P0 — Mode A Greenfield Planning & Markdown Report Engine:** Enable `PlannerAgent` + `ChronixOrchestrator` to research technologies, plan architecture/business logic/testing, and output evaluated Markdown documents when no workspace is attached.
3. **P1 — Dashboard Full Observability & Report Viewer:** Wire `codingSummary`, `modelInvocations`, and `executionRecords` into `WorkspaceInsights.tsx` and add Markdown report preview/export.
4. **P1 — Target-Project Security/CVE & Business Logic Analyzers:** Add `npm audit` / `pip-audit` / OSV + static security checks and domain-logic/state-machine analysis.
5. **P2 — Multi-Language & UI/UX/Performance Verification:** Add Go/Rust/Java manifest parsing & isolated test runners, plus Playwright/Lighthouse verification for web targets.

---

## 14. Top 5 Next Tasks to Build

1. **Workspace Name Auto-Resolution for Mode B:** Match project names mentioned in `userRequest` against `workspaces.list()` in `ChronixOrchestrator.startRun` when `workspaceId` is omitted.
2. **Wire `IsolatedProjectRunner` into `ChronixOrchestrator` for Mode B Verification:** Allow read-only local project checks (copy to temp dir, install deps, run tests/typecheck/build, verify zero changes to original workspace).
3. **Implement Mode A Greenfield Workflow in `PlannerAgent` & `Orchestrator`:** Remove the `No workspace attached` dead-end for new-project ideation and trigger research + architecture/business-logic/test planning.
4. **Build Structured Markdown Report Generator & Evaluator:** Generate and quality-score Mode A (architecture/PRD/testing specs) and Mode B (root-cause/verification reports) Markdown artifacts.
5. **Wire `codingSummary`, `modelInvocations`, and `executionRecords` in `AppShell.tsx` & `WorkspaceInsights.tsx`:** Surface live and persisted execution evidence in `ExecutionPlan.tsx`.
