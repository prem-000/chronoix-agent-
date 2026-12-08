# Chronioix Phase 15 — Dual-Mode Request Understanding Implementation Report

**Date:** 2026-12-08  
**Repository:** `C:\Users\ADMIN\python\chronoix`  
**Node.js Version:** `v20.20.2`

---

## 1. Files Inspected and Changed

### Files Inspected
- `src/orchestration/orchestrator.ts`
- `src/agents/planner/plannerAgent.ts`
- `src/orchestration/completionValidator.ts`
- `tests/orchestration.fixes.test.ts`
- `tests/phase12.autonomous.test.ts`

### Files Added / Changed
- **Added:** `src/orchestration/requestClassifier.ts` — Zod-validated `RequestClassificationSchema`, `classifyUserRequestDeterministic`, `classifyUserRequest` (with optional `LLMRouter` refinement), `extractProjectName`, `extractAnalysisScopes`, and `extractConstraints`.
- **Modified:** `src/agents/planner/plannerAgent.ts` — Integrated `classification?: RequestClassification` into `PlannerInput` and `buildDeterministicSteps` for Mode A (`mode_a_new_project`), Mode B (`mode_b_existing_project`), and `ambiguous` requests.
- **Modified:** `src/orchestration/orchestrator.ts` — Added `requestClassification` to `OrchestrationState`, classifies requests in `loadConversation`, handles Phase 15 clarification & Mode B scope-capture `planner` steps, prevents `"Authorize a workspace folder..."` on Mode A and ambiguous requests, and persists `request_classification` in `runs.state_json` and `conversation_messages.metadata`.
- **Added:** `tests/phase15.dual-mode.test.ts` — Covers all 7 required prompts and end-to-end orchestrator runs for Mode A, Mode B, and ambiguous clarification.

---

## 2. Architecture and Request Flow

```text
User Request (conversationId, userRequest, workspaceId)
  │
  ▼
ChronixOrchestrator.executeGraph -> loadConversation
  │  calls classifyUserRequest({ userRequest, hasWorkspace, router })
  ▼
PlannerAgent.createPlan({ ..., classification })
  ├── Mode A (mode_a_new_project, no workspace required)
  │     ├─ Step 0: Research technologies & reference repositories (agent: research)
  │     └─ Step 1: Synthesize Mode A planning deliverables (agent: system)
  ├── Mode B (mode_b_existing_project)
  │     ├─ If workspace attached: standard workspace inspection/dependency/architecture steps
  │     └─ If no workspace yet: capture project_name + analysis_scopes -> ready_for_phase_16_discovery=true
  └── Ambiguous (mode: ambiguous)
        └─ Step 0: Request targeted clarification (agent: planner) -> single question
  │
  ▼
persistConversation + runs.state_json
  └─ Stores `request_classification` for downstream Phase 16 discovery & UI observability
```

---

## 3. Classifier Schema and Examples

Schema (`RequestClassificationSchema` in `src/orchestration/requestClassifier.ts`):
- `mode`: `'mode_a_new_project' | 'mode_b_existing_project' | 'ambiguous'`
- `confidence`: `'high' | 'medium' | 'low'`
- `project_name`: `string | null`
- `analysis_scopes`: `('architecture' | 'business_logic' | 'security' | 'performance' | 'ui_ux' | 'testing' | 'dependencies' | 'feature_addition' | 'improvement_planning' | 'general_analysis')[]`
- `constraints`: `string[]`
- `desired_outcome`: `string | null`
- `workspace_required`: `boolean`
- `ready_for_phase_16_discovery`: `boolean`
- `clarification_question`: `string | null`
- `rationale`: `string`

### Verified Prompt Classifications
1. `"Build a hospital management application."` → `mode_a_new_project`, `workspace_required: false`, `ready_for_phase_16_discovery: false`, `analysis_scopes: ['architecture', 'business_logic', 'dependencies', 'testing']`
2. `"Plan an AI-powered attendance system."` → `mode_a_new_project`, `workspace_required: false`, `constraints: ['AI-powered']`
3. `"Analyse my QUALIX project."` → `mode_b_existing_project`, `project_name: 'QUALIX'`, `workspace_required: true`, `ready_for_phase_16_discovery: true`
4. `"Check the security and performance of my QUALIX project."` → `mode_b_existing_project`, `project_name: 'QUALIX'`, `analysis_scopes: ['security', 'performance']`, `ready_for_phase_16_discovery: true`
5. `"Evaluate the business logic of my existing application."` → `mode_b_existing_project`, `project_name: null`, `analysis_scopes: ['business_logic']`, `ready_for_phase_16_discovery: true`
6. `"I want to add payment functionality to my project."` → `mode_b_existing_project`, `project_name: null`, `analysis_scopes: ['feature_addition', 'business_logic']`, `ready_for_phase_16_discovery: true`
7. `"Check it."` → `ambiguous`, `clarification_question` populated, `ready_for_phase_16_discovery: false`

---

## 4. Test Cases and Actual Results

Executed with Node.js `v20.20.2`:
- `npm run contracts:validate`: **PASS** (exit code `0`)
- `npm run typecheck` (`tsc --noEmit`): **PASS** (exit code `0`)
- `npm run build` (`tsc -p tsconfig.json`): **PASS** (exit code `0`)
- `npx vitest run tests/phase15.dual-mode.test.ts tests/orchestration.fixes.test.ts tests/phase3.orchestration.test.ts tests/phase10.reliability.test.ts`: **PASS** (`4` test files passed, `21/21` tests passed — `4/4` in `tests/phase15.dual-mode.test.ts`, `7/7` in `tests/orchestration.fixes.test.ts`, `4/4` in `tests/phase3.orchestration.test.ts`, `6/6` in `tests/phase10.reliability.test.ts`).

---

## 5. Existing Features Preserved & Boundaries Respected

- OpenCode CLI / Big Pickle (`LLMRouter`, `OpenCodeCliProvider`), GitHub `ResearchService`, `WorkspaceAgent`, `AutonomousCodingAgent`, SQLite schema, and existing workspace data are completely preserved.
- Phase 16 local project discovery (`workspaces.list()` matching) and isolated local-project verification (`IsolatedProjectRunner`) were **intentionally not implemented** in this phase.
- **No external application source files were modified.**

---

## 6. Known Limitations

- Mode B requests without an attached `workspaceId` record `project_name`, `analysis_scopes`, and `ready_for_phase_16_discovery: true`, and await Phase 16 local project discovery to resolve the local workspace path.
- Mode A research steps trigger `ResearchService`; if offline without `GITHUB_TOKEN` or mocked `githubFetch`, research reports 0 inspected repositories honestly.

---

## 7. Acceptance Criteria Status

| Criterion | Status | Evidence |
| --- | --- | --- |
| Structured request classifier (`RequestClassificationSchema`) | `PASS` | `src/orchestration/requestClassifier.ts` |
| Natural-language Mode A / Mode B / feature / security / perf / business logic detection | `PASS` | `tests/phase15.dual-mode.test.ts` (Test 1, all 7 prompts) |
| Extract project name, scope, constraints, desired outcome | `PASS` | `QUALIX`, `security`, `performance`, `business_logic`, `feature_addition`, `AI-powered` |
| Mode A works without workspaceId & never asks to attach workspace | `PASS` | `tests/phase15.dual-mode.test.ts` (Test 2) |
| Mode B records project name & scope for Phase 16 | `PASS` | `tests/phase15.dual-mode.test.ts` (Test 3) |
| Ambiguous request asks one targeted clarification question | `PASS` | `tests/phase15.dual-mode.test.ts` (Test 4) |
| Contracts, typecheck, build & regression tests pass | `PASS` | Exit code `0`, `21/21` tests passed |
