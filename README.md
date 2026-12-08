# Chronix — Specification Pack

Evidence-driven, local-first engineering intelligence and continuous learning agent.
**Reads, researches, explains, evaluates and learns. Never silently modifies the user's original projects.**

## Docs (`/docs`)
| File | Covers |
|------|--------|
| PROJECT_VISION.md | Problem, objectives, users, innovation |
| PRODUCT_REQUIREMENTS.md | Functional + non-functional requirements |
| SYSTEM_ARCHITECTURE.md | Components, interactions, diagrams |
| AGENT_DESIGN.md | Agent roles, delegation, coordination |
| WORKFLOW_DESIGN.md | End-to-end flows and decision trees |
| GITHUB_INTEGRATION.md | Read-only GitHub API, auth, rate limits |
| RESEARCH_ENGINE.md | Discovery, retrieval, ranking |
| MEMORY_ARCHITECTURE.md | Task/permanent memory, learning, revalidation |
| LLM_ROUTER.md | Provider abstraction, fallback (OpenCode, Big Pickle) |
| EVALUATION_FRAMEWORK.md | Seven-dimension evaluation, system metrics |
| SECURITY_AND_PRIVACY.md | Threat model, secrets, sandbox |
| UI_UX_SPECIFICATION.md | Pages, chat, diagrams, status patterns |
| API_CONTRACTS.md | Endpoints and schema catalog |
| DEPLOYMENT.md | Setup, env vars, production |
| ROADMAP.md | Phases, milestones, risks |
| DECISIONS.md | ADRs |

## Contracts (`/contracts`)
JSON Schema (draft 2020-12). `examples/` must validate; `examples/invalid/` must be rejected.
Run: `pip install jsonschema referencing && python contracts/validate.py`

## Items to verify before implementation
- OpenCode / Big Pickle API details (endpoints, auth, model IDs, limits).
- GitHub endpoint availability and rate limits (re-check current docs).
- Mastra and LangGraph.js capabilities at Phase 3 start.
