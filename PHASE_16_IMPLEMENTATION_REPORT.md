# Chronioix Phase 16 — Automatic Local Project Discovery Implementation Report

**Date:** 2026-12-08  
**Runtime:** Node.js `v20.20.2` (Windows)  
**Scope:** Phase 16 — Automatic Local Project Discovery (strictly project discovery & resolution; Phase 17 verification intentionally not implemented).

---

## 1. Executive Summary

Phase 16 automatic local project discovery has been implemented and integrated into Chronioix using the existing `WorkspaceService`, `ReadOnlyFsGateway`, `WorkspaceIndexer`, `AuditLogger`, `ContractValidator`, `ConversationService`, `PlannerAgent`, and `ChronixOrchestrator`. Users can now reference authorized local projects by name in natural-language Mode B requests (e.g., `"Analyse my QUALIX project. Check business logic, security, UI and performance."`) without providing a folder path, GitHub URL, `workspaceId`, uploaded files, or pasted source code.

---

## 2. Files Inspected

- `CHRONOIX_CURRENT_PROJECT_STATUS.md`
- `package.json`, `tsconfig.json`, `vitest.config.ts`
- `src/workspace/workspaceService.ts`
- `src/orchestration/orchestrator.ts`
- `src/orchestration/requestClassifier.ts`
- `src/orchestration/completionValidator.ts`
- `src/agents/planner/plannerAgent.ts`
- `src/agents/workspace/workspaceAgent.ts`
- `src/agents/workspace/workspaceTools.ts`
- `src/conversations/conversationService.ts`
- `src/db/sqlite.ts`
- `src/fs/readOnlyFsGateway.ts`, `src/fs/ignoreRules.ts`
- `src/intelligence/stackDetector.ts`, `src/intelligence/manifestParser.ts`, `src/intelligence/workspaceIndexer.ts`, `src/intelligence/workspaceWalker.ts`, `src/intelligence/architectureAnalyzer.ts`, `src/intelligence/dependencyGraph.ts`, `src/intelligence/lexicalIndex.ts`
- `src/api/server.ts`, `src/index.ts`, `src/config.ts`, `src/utils/runtime.ts`
- `src/audit/auditLogger.ts`, `src/events/eventStore.ts`, `src/security/authorization/rbac.ts`, `src/infrastructure/config/envConfig.ts`
- `src/contracts/validator.ts`, `scripts/validate-contracts.ts`, `scripts/generate-contract-types.ts`
- `contracts/common.defs.schema.json`, `contracts/workspace.schema.json`, `contracts/workspace-authorize-request.schema.json`, `contracts/plan-step.schema.json`, `contracts/run.schema.json`, `contracts/stream-event.schema.json`, `contracts/audit-event.schema.json`
- `src/types/contracts.ts`, `apps/dashboard/src/types/contracts.ts`
- `src/research/researchService.ts`, `src/github/client/githubClient.ts`, `src/execution/isolatedProjectRunner.ts`, `src/execution/workers/agentWorker.ts`, `src/learning/learningService.ts`, `src/evaluation/reporting/evaluationService.ts`, `src/infrastructure/database/repositoryInterfaces.ts`
- `apps/dashboard/src/components/workspace/WorkspacePage.tsx`, `apps/dashboard/src/components/layout/AppShell.tsx`, `apps/dashboard/src/components/layout/Sidebar.tsx`, `apps/dashboard/src/components/chat/ChatContainer.tsx`, `apps/dashboard/src/components/chat/WorkspaceInsights.tsx`, `apps/dashboard/src/components/chat/MessageComposer.tsx`, `apps/dashboard/src/lib/api-client.ts`, `apps/dashboard/next.config.mjs`
- `tests/phase1.security.test.ts`, `tests/phase2.intelligence.test.ts`, `tests/phase3.orchestration.test.ts`, `tests/phase7.production.test.ts`, `tests/phase8.e2e.test.ts`, `tests/phase12.autonomous.test.ts`, `tests/phase15.dual-mode.test.ts`, `tests/orchestration.fixes.test.ts`, `apps/dashboard/tests/phase3.chat.test.tsx`, `apps/dashboard/tests/workspace-layout.test.tsx`

---

## 3. Files Created and Modified

### Created
- `contracts/project-discovery-result.schema.json` — JSON Schema Draft 2020-12 contract for `ProjectDiscoveryResult` and `ProjectDiscoveryCandidate` reusing `common.defs.schema.json` (`SchemaVersion`, `WorkspaceId`).
- `contracts/examples/project-discovery-result.example.json` — Valid `ProjectDiscoveryResult` contract example.
- `contracts/examples/invalid/project-discovery-result.invalid-status.json` — Invalid status contract rejection fixture.
- `src/workspace/localProjectDiscoveryService.ts` — `LocalProjectDiscoveryService` implementation.
- `tests/phase16.project-discovery.test.ts` — Phase 16 acceptance, security, multi-manifest, and orchestrator integration suite (13 tests).
- `PHASE_16_IMPLEMENTATION_REPORT.md` — This implementation report.

### Modified
- `contracts/workspace-authorize-request.schema.json` — Added optional `aliases` array property.
- `scripts/generate-contract-types.ts` — Included `project-discovery-result.schema.json` and `ProjectDiscoveryStatus` type alias.
- `src/types/contracts.ts` — Regenerated from schemas via `npm run contracts:generate`.
- `apps/dashboard/src/types/contracts.ts` — Re-exported `ProjectDiscoveryResult`, `ProjectDiscoveryCandidate`, `ProjectDiscoveryStatus`, and `ProjectMatchMethod`.
- `src/workspace/workspaceService.ts` — Added `extractWorkspaceAliases()`, optional `aliases`/`metadata` support in `authorize()`, and `registerAliases()` persisting aliases in existing `workspaces.metadata_json` without SQLite schema changes.
- `src/orchestration/requestClassifier.ts` — Refined `extractProjectName()` (quoted names, `my project <Name>`, stop-word filtering) and `hasExistingOwnerCue` (handles non-alphanumeric project tokens like traversal probes so Phase 16 security validation catches them).
- `src/agents/planner/plannerAgent.ts` — Added `discoveryResult` support to `PlannerInput` and deterministic discovery plan steps (`FOUND`, `MULTIPLE_MATCHES`, `NOT_FOUND`, `ACCESS_DENIED`/`INVALID_PATH`).
- `src/orchestration/orchestrator.ts` — Added `discoverLocalProject` graph node, `LocalProjectDiscoveryService` integration, pending ambiguous selection persistence (`pending_discovery_selection` in `messages.metadata_json` and `runs.state_json`) and multi-turn resolution preserving original request and `analysis_scopes`, plus discovery-aware responses.
- `src/api/server.ts` — Added `discovery` to `ChronixRuntime`/`createChronixApp`, optional `aliases` on `POST /v1/workspaces`, `POST /v1/workspaces/discover`, and `POST /v1/workspaces/:id/aliases`.
- `src/index.ts` — Instantiated `LocalProjectDiscoveryService` and wired it into `ChronixOrchestrator`, `createChronixApp`, and `ChronixRuntime`.

---

## 4. Project Discovery Architecture

```text
User Query (workspaceId omitted or null)
  └─> ChronixOrchestrator (loadConversation)
        ├─ Checks unresolved pending_discovery_selection in conversation messages
        │    ├─ Candidate chosen (by #index, workspaceId, path, or unique token)
        │    │    └─ Re-verifies via LocalProjectDiscoveryService.resolveByWorkspaceId
        │    │         └─ Restores original userRequest, analysis_scopes, constraints
        │    └─ Ambiguous reply -> Re-prompts with preserved candidates & scopes
        └─ Otherwise runs Phase 15 classifyUserRequest()
  └─> discoverLocalProject graph node
        ├─ Mode A / ambiguous / explicit workspaceId -> Skips discovery
        └─ Mode B (workspaceId === null) -> LocalProjectDiscoveryService.discover()
              ├─ Rejects traversal / null bytes / encoded paths / UNC (INVALID_PATH)
              ├─ Queries WorkspaceService.list(false, ownerId)
              ├─ Verifies canonical_root & root_path integrity
              ├─ Enumerates authorized root & shallow manifest subdirs (<= depth 2)
              ├─ Inspects lightweight manifests via ReadOnlyFsGateway
              └─ Returns schema-validated ProjectDiscoveryResult
                   ├─ FOUND -> Updates run.workspace_id, plans discovery + workspace steps
                   ├─ MULTIPLE_MATCHES -> Stores pending_discovery_selection, asks user
                   ├─ NOT_FOUND -> Explains missing project, offers workspace authorization
                   └─ ACCESS_DENIED / INVALID_PATH -> Fails step cleanly with safe refusal
```

### Supported Lightweight Identity Sources
All file reads are routed strictly through `ReadOnlyFsGateway`:
- `package.json` (unscoped and `@scope/name`, TypeScript/JavaScript, Next.js/Nuxt/NestJS/Svelte/Angular/Vue/React/Hono/Fastify/Express/Electron/Vite, project type)
- `tsconfig.json` (TypeScript language evidence)
- `pyproject.toml` (`[project]` / `[tool.poetry]` name, FastAPI/Django/Flask/Streamlit/Tornado/aiohttp/Typer/Click, CLI scripts)
- `requirements.txt` (Python language & framework detection)
- `Cargo.toml` (`[package]` name, Axum/Actix Web/Rocket/Tauri/Clap/Tokio, crate/CLI/workspace type)
- `go.mod` (`module` path and short segment, Gin/Fiber/Echo/Cobra)
- `pom.xml` & `settings.gradle(.kts)` / `build.gradle(.kts)` (project `artifactId`/`name`/`rootProject.name`, Java/Kotlin, Spring Boot/Quarkus/Micronaut)
- `composer.json` (`name` and short segment, PHP, Laravel/Symfony)
- `.NET` solution/project files (`*.sln`, `*.csproj`, `*.fsproj`, `*.vbproj`, `<AssemblyName>`, `<RootNamespace>`, C#/F#/VB.NET, ASP.NET Core)
- `README.md` / `README.*` (H1 heading fallback; never used for framework inference)
- Existing Chronioix metadata (`WorkspaceRecord.name`, `metadata.aliases`, and persisted `WorkspaceIndex`)

---

## 5. Matching and Ranking Logic

Candidates are deduplicated by `(workspaceId, canonicalProjectRoot)` and evaluated using deterministic, transparent scoring (`0–100`):

| Priority | Match Method | Score | Condition |
| --- | --- | --- | --- |
| 1 | `exact_workspace_name` | 100 | Authorized workspace `name === query` (workspace root) |
| 2 | `exact_folder_name` | 96 | Directory basename `=== query` |
| 3 | `exact_manifest_name` | 94 | Manifest `name` (or unscoped short name) `=== query` |
| 4 | `exact_alias` | 92 | Registered `metadata.aliases` entry `=== query` |
| 5 | `case_insensitive_workspace_name` | 88 | Lowercase workspace `name === query.toLowerCase()` |
| 6 | `case_insensitive_folder_name` | 85 | Lowercase folder basename `=== query.toLowerCase()` |
| 7 | `case_insensitive_manifest_name` | 83 | Lowercase manifest name `=== query.toLowerCase()` |
| 8 | `case_insensitive_alias` | 80 | Lowercase registered alias `=== query.toLowerCase()` |
| 9 | `normalized_name` | 75 | Separator-normalized equality (`[-_.\s]+` stripped) |
| 10 | `readme_heading` | 70 | Exact/case-insensitive README H1 title match |
| 11 | `single_authorized_workspace` | 60 / 50 | Mode B with `projectName === null` when 1 (60) or >1 (50) authorized workspaces exist |

- **Multiple matches (`MULTIPLE_MATCHES`):** Never selects arbitrarily when >= 2 distinct projects match (including mixed-case duplicates like `QUALIX` and `qualix`). Returns all `candidateProjects` with `workspaceId`, `workspaceName`, `projectName`, `projectRoot`, stack, `matchMethod`, and `matchScore`, and saves `pending_discovery_selection` so the user only replies with a number, workspace ID, or distinguishing path/token on the next turn.
- **No matches (`NOT_FOUND`):** Clearly states no matching authorized local project was found, offers workspace authorization (`Authorize Read-Only` / `POST /v1/workspaces`), and never fabricates project identity.

---

## 6. Authorization and Path-Security Controls

- **Authorized-root enforcement:** Only queries `workspaces.list(false, ownerId)` (status `'authorized'` owned by the authenticated tenant/conversation owner). Never scans the filesystem globally.
- **Tenant & revocation enforcement:** Cross-tenant or revoked workspace matches return `ACCESS_DENIED` without reading target disk files or exposing filesystem paths (`projectRoot: null`, `candidateProjects: []`), and append `fs.access_denied` audit records.
- **Path normalization & traversal rejection:** Rejects `..` traversal, URL-encoded `%2e`/`%2f`/`%5c`, null bytes (`\0`), UNC paths (`\\`, `//`), and absolute paths in `projectName` or suspicious system path patterns in prompts (`INVALID_PATH`), auditing every rejection.
- **Symlink escape prevention:** `verifyWorkspaceRoot()` verifies `fs.realpathSync(ws.root_path) === fs.realpathSync(ws.canonical_root)`. `detectEscapingSymlinksInDir()` and `ReadOnlyFsGateway` check directory/manifest symlinks (and Windows junctions) against `ws.canonical_root`, rejecting escaping targets with `INVALID_PATH` and auditing `symlink_escape`.
- **Secret & environment isolation:** All file reads use `ReadOnlyFsGateway`, which unconditionally excludes `.env`, `.env.*`, `*.pem`, `*.key`, `secrets.json`, `secrets.yaml`, `.aws/`, `.ssh/`, etc. `LocalProjectDiscoveryService` contains zero `process.env` reads, zero `child_process` calls, and filters extracted names against secret token patterns.
- **Zero mutations:** Read-only throughout; does not run scripts, install dependencies, or alter target project files or existing SQLite workspace history.

---

## 7. Test Cases and Actual Execution Results

### Phase 16 Acceptance Suite (`tests/phase16.project-discovery.test.ts`)
Executed after final code edit (`npx vitest run tests/phase16.project-discovery.test.ts` and within `task-314`): **13/13 PASS**.

| # | Acceptance Scenario | Status | Verified Result |
| --- | --- | --- | --- |
| 1 | `"Analyse my QUALIX project."` — discovers correct project | **PASS** | Resolved `QUALIX` (`ws_...`), `TypeScript`, `Next.js`, `web_application`, score `100`, scopes `[business_logic, security, ui_ux, performance]`, unchanged tree hash |
| 2 | Case-insensitive lookup + registered aliases | **PASS** | Resolved `qualixsuite`, `qualixfolder`, `qlxapp`, and `qualixapi` via `POST /v1/workspaces/:id/aliases` and `POST /v1/workspaces/discover` |
| 3 | Resolved from `package.json` & other supported manifests | **PASS** | Resolved `package.json` (`@acme/qualix`), `Cargo.toml`, `go.mod`, `pom.xml`, `composer.json`, `.csproj`, and nested project root inside authorized hub |
| 4 | Two projects with same name — asks user to choose | **PASS** | Returned `MULTIPLE_MATCHES` with 2 distinct candidates (`workspaceId`, `projectRoot`) and selection prompt |
| 5 | Unknown project — returns `NOT_FOUND` | **PASS** | Returned `NOT_FOUND`, `projectRoot: null`, offered workspace authorization |
| 6 | Unauthorized workspace — returns `ACCESS_DENIED` | **PASS** | Cross-tenant, revoked, and unauthorized path attempts all returned `ACCESS_DENIED` with zero path leakage |
| 7 | Path traversal attempt — rejected | **PASS** | `../outside`, `..\outside\secret`, `%2e%2e/outside`, null byte, UNC, and prompt traversal `"Analyse my ../outside/secret project."` rejected as `INVALID_PATH` (and system paths rejected as `INVALID_PATH`/`ACCESS_DENIED`) |
| 8 | Symlink pointing outside authorized root — rejected | **PASS** | Windows junction / symlink `ws/QUALIX -> outside` rejected as `INVALID_PATH`, `fs.access_denied` (`symlink_escape`) audited |
| 9 | Existing explicit `workspaceId` — continues to work | **PASS** | Completed with `WorkspaceAgent` using explicit `workspaceId` |
| 10 | Mode A request — does not invoke discovery | **PASS** | `discovery.discover` and `resolveByWorkspaceId` spied: `0` calls, `run.state.project_discovery === null` |
| 11 | Pending ambiguous selection — preserves original task & scopes | **PASS** | Turn 1 stored `pending_discovery_selection`; Turn 2 reply `"2"` resolved `wsB` while preserving original goal and all 4 `analysis_scopes` |
| 12 | Secret files and env vars are not read | **PASS** | `.env`, `.env.local`, `secrets.json`, `keys/private.pem`, and `process.env.CHRONIX_TEST_SECRET_MARKER` absent from `fs.read` audits, discovery result, messages, and events; tree hash identical |
| 13 | HTTP API end-to-end discovery & unspecified-name Mode B | **PASS** | `POST /api/conversations/:id/runs` without `workspace_id` resolved `apps/qualix` inside monorepo; single-workspace Mode B without project name resolved via `single_authorized_workspace` |

### Regression & Build Verification Results

| Check / Command | Status | Observed Output / Notes |
| --- | --- | --- |
| `npm run contracts:validate` | **PASS** | All schemas compiled (including `project-discovery-result.schema.json`), all valid examples passed, all invalid examples rejected (exit `0`) |
| `npm run typecheck` (`tsc --noEmit`) | **PASS** | Exit `0` |
| `npm run build` (`tsc -p tsconfig.json`) | **PASS** | Exit `0` |
| `apps/dashboard` `npm run typecheck` | **PASS** | Exit `0` |
| `apps/dashboard` `npm test` (`vitest run`) | **PASS** | `7` test files passed, `27/27` tests passed |
| Targeted Phase 1, 2, 3, 15, 16 & orchestration suite (`npx vitest run tests/phase16.project-discovery.test.ts tests/phase15.dual-mode.test.ts tests/phase3.orchestration.test.ts tests/orchestration.fixes.test.ts tests/phase1.security.test.ts tests/phase2.intelligence.test.ts`) | **PASS** | `6` test files passed, `44/44` tests passed |
| Full non-real root test suite (`npx vitest run --exclude tests/phase9.opencode.real.test.ts --exclude tests/phase11.research.real.test.ts --exclude tests/phase14.llm-coding.real.test.ts`) | **PARTIAL** | `19` test files passed, `128` passed, `1` opt-in skipped (`CHRONIX_REAL_CLONE_TEST`); `2` unrelated test failures: (1) `tests/phase7.production.test.ts` (`Check workspace status` expected `'FAILED'` — pre-existing baseline failure also observed before Phase 16 edits due to Phase 15 `'ambiguous'` classification), (2) `tests/phase13.completion.test.ts` test #5 hit Windows `EBUSY` on temp directory cleanup during full parallel suite |
| Standalone `npx vitest run tests/phase13.completion.test.ts` | **FAIL** | Environmental Windows `EBUSY` / Python venv `pip install` slowness (`3 passed, 2 failed` in `266.97s`: test #3 hit `EBUSY` on `rmdir`, test #5 failed before `baseline_test` stage; note `tests/phase14.llm-coding.test.ts` 18/18 passed in the full suite) |
| Live external tests (`phase9.opencode.real.test.ts`, `phase11.research.real.test.ts`, `phase14.llm-coding.real.test.ts`) | **NOT VERIFIED** | Intentionally excluded to avoid external network/LLM runs during Phase 16 validation |
| `apps/dashboard` `npm run build` | **NOT VERIFIED** | Not re-run (dashboard runtime components were not modified; dashboard `typecheck` and `27/27` unit tests passed) |

---

## 8. Existing Features Preserved

- Phase 15 dual-mode classification (`tests/phase15.dual-mode.test.ts`: `4/4` PASS) — Mode A never triggers local project discovery; Mode B captures `project_name` and `analysis_scopes`; ambiguous requests ask a targeted clarification question.
- Explicit `workspaceId` orchestration (`tests/phase3.orchestration.test.ts`: `4/4` PASS; `tests/orchestration.fixes.test.ts`: `7/7` PASS) — Explicit workspace runs, SSE replay, cancellation, and revoked-workspace failure remain intact.
- Read-only filesystem security (`tests/phase1.security.test.ts`: `11/11` PASS) and workspace indexing (`tests/phase2.intelligence.test.ts`: `5/5` PASS).
- Dashboard UI & workspace switching (`apps/dashboard` `vitest run`: `7` files, `27/27` PASS).
- Existing `.chronix-local/chronix.db` database and workspace records preserved without destructive migrations.

---

## 9. Incomplete Requirements & Known Limitations

1. **Incomplete Phase 16 requirements:** None within Phase 16 discovery scope. (Phase 17 isolated verification, security scanning, UI/performance testing, and dependency installation remain out of scope.)
2. **Pre-existing unrelated test failure:** `tests/phase7.production.test.ts` line 313 (`Check workspace status` with `workspaceId: null`) fails because Phase 15 classifies short <=5-word prompts without owner cues as `'ambiguous'` (`COMPLETED` clarification) instead of `'FAILED'`. Left unmodified to preserve Phase 15 behavior and unrelated test integrity.
3. **Environmental Windows `phase13.completion.test.ts` instability:** Isolated Python venv creation/`pip install` and Windows directory handle locking (`EBUSY` on `fs.rmSync`) caused failures in `tests/phase13.completion.test.ts` unrelated to Phase 16.
4. **Known functional limitations of Phase 16:**
   - Project discovery inspects up to depth 2 inside authorized workspaces (`ws.canonical_root`, top-level directories, and recognized monorepo container folders such as `apps/`, `packages/`, `services/`, `projects/`, `modules/`, `clients/`, `backend/`, `frontend/`). Deeply nested projects at depth >= 3 require authorizing a closer parent folder or explicit alias.
   - `AppShell.tsx` in the dashboard still defaults a new conversation's initial `workspaceId` to `workspaces[0]?.id ?? null` when workspaces are already loaded (`apps/dashboard/tests/workspace-layout.test.tsx` asserts this behavior). When an API or conversation is started with `workspace_id: null`, automatic discovery resolves the project by name.
   - Mode B prompts mentioning a bare project name without any Mode B noun/owner cue (e.g., `"Check QUALIX"` without `"my ... project"` / `"app"` / `"codebase"`) may still be classified as `ambiguous` by Phase 15 `requestClassifier.ts`.

---

## 10. Target Project Integrity Confirmation

No target project source files, manifests, configurations, or dependencies were modified by Phase 16 implementation or tests. All Phase 16 tests executed against isolated temporary fixtures under `os.tmpdir()` and verified identical `ReadOnlyFsGateway.computeWorkspaceTreeHash()` values before and after discovery and orchestration runs.
