# Chronix — UI/UX Specification

Stack: Next.js dashboard; Mermaid for diagram source; interactive graph renderer (e.g., React Flow or Cytoscape.js — decision pending in `DECISIONS.md`).

## 1. Design Principles
1. **Concise by default, deep on demand.** Short answers; evidence, logs and metadata collapsed.
2. **Evidence visible.** Every claim links to a source or evidence item.
3. **Time is explicit.** Search time and repository update times always shown separately, with timezone.
4. **Honest states.** `unavailable`, `not_evaluated`, `stale` are displayed, never hidden.
5. **User in control.** Anything affecting the user's environment requires explicit confirmation.
6. **Accessible and keyboard-first.**

## 2. Information Architecture
```mermaid
flowchart LR
  NAV[Sidebar] --> CH[Intelligence Chat]
  NAV --> WS[Workspace Explorer]
  NAV --> ID[Idea Intelligence]
  NAV --> RX[Research Explorer]
  NAV --> AC[Agent Center]
  NAV --> EC[Evaluation Center]
  NAV --> ML[Memory & Learning]
  NAV --> SA[Security & Audit]
  NAV --> ST[Settings]
```
Global elements: workspace switcher, LLM/GitHub connection status, rate-limit indicator, active-tasks tray, command palette (⌘/Ctrl+K).

## 3. Intelligence Chat (primary)
**Layout:** conversation (center), collapsible right panel (Evidence · Evaluation · Diagram · Sources).

**Assistant message anatomy**
1. **Direct answer** (1–3 sentences).
2. **Short explanation.**
3. **Recommended approach** (compact steps).
4. **Evidence & sources** — collapsed chip row "6 sources · searched 03 Dec 2026 13:10 IST".
5. **Evaluation strip** — seven dimension chips (✓ pass, ◐ partial, ✕ fail, — not evaluated); click → evidence.
6. **Diagram** — inline preview; "Open interactive".
7. **Next steps** — suggested actions as buttons (e.g., "Run isolated test").

**Live status** (streaming): step timeline — *Planning → Reading project → Retrieving memory → Searching GitHub → Evaluating → Drawing diagram*; each step expandable for details; cancel button.

**Composer:** text, workspace selector, freshness selector (24h/7d/30d/90d/custom/most relevant), toggles: "Use memory", "Allow isolated experiment (asks first)".

**Memory reuse banner:** "Based on a finding last verified 12 Nov 2026 — revalidating…" with state.

## 4. Workspace Explorer
- File tree (read-only badge visible), search, file viewer with syntax highlighting.
- Project summary card: stack, entry points, package managers, size, last indexed time.
- Tabs: Structure · Dependencies · Architecture · Issues.
- "Read-only" lock indicator; no edit affordance anywhere.
- Index status and excluded files list (with reason, e.g., secrets pattern).

## 5. Idea Intelligence
Input idea → structured sections: Feasibility, Alternatives, Prior art, Risks, Suggested stack; comparison table across alternatives with evidence links; save to memory (as `unresolved` or `decision`).

## 6. Research Explorer
- Search bar + **freshness controls** + filters (language, license, min stars, archived).
- **Search record header:** timestamp, timezone/offset, query, filters (copyable).
- Results table columns: Repo · Relevance · Last commit · Latest release · Last updated · Stars · Forks · License · Advisories · Compatibility.
- Dual-time display: "Searched 13:10 IST" vs "Last commit 2 days ago (01 Dec 2026)".
- Comparison drawer (2–4 repos), score breakdown with adjustable weights.
- Unavailable fields show `—` with tooltip reason.

## 7. Agent Center
- Live graph of the LangGraph run (nodes: agents; edge states: pending/running/done/failed).
- Node inspector: inputs, outputs, tools used, tokens, duration, evidence produced.
- Tool-call log; checkpoint list; human-gate requests.

## 8. Evaluation Center
- Recommendation evaluations list with filters.
- Detail: seven-dimension table with evidence and rubric version.
- Experiments: status, commands, logs, test results, cleanup status.
- Rankings and benchmark trends (system quality metrics).

## 9. Memory & Learning
- Tabs: Validated · Failed experiences · Unresolved · Decisions.
- Record card: finding, evidence, versions, last verified, revalidate-after, status chip (`current` / `stale` / `expired`).
- Actions: revalidate, edit, expire, delete. Timeline of learning events.

## 10. Security & Audit
- Permissions list (workspaces, GitHub, LLM providers) with revoke.
- Audit log viewer (filter by event type, trace ID), hash-chain integrity indicator.
- Sandbox records and **cleanup evidence** (before/after resource checks).
- Egress log summary (what left the machine, to whom, size).

## 11. Settings
Local runtime (ports, paths, ignore rules) · Model providers and routing profiles · GitHub auth · MCP connections · Data egress mode · Retention · Timezone and date format · Theme · Export/delete data.

## 12. Visualization Specification
| Diagram | Source | Renderer | Interaction |
|---------|--------|----------|-------------|
| Architecture | Workspace analysis | Mermaid preview → interactive graph | Zoom, pan, click node → files/evidence |
| Workflow | Agent/graph run | Mermaid / graph | Highlight active node |
| Dependency tree | Dependency graph | Interactive tree/graph | Collapse, filter by depth, highlight conflicts/advisories |
| Sequence | Component interactions | Mermaid | Step through |
- **Traceability:** each node has `evidence_refs`; inspector lists them. Nodes lacking evidence are not rendered.
- Export: Mermaid source, SVG, PNG.
- Large graphs: clustering, progressive loading, depth limit with expand.
- Accessible: text alternative (outline view) for every diagram; color not sole indicator.
- Theme-aware (light/dark).

## 13. Status & Feedback Patterns
| State | UI |
|-------|----|
| Running | Spinner + step name + elapsed |
| Partial | Banner "Partial results — GitHub rate limit reached; resets 13:42 IST" |
| Degraded LLM | Notice "Fallback provider in use" |
| Stale memory | Amber chip + revalidate action |
| Experiment awaiting approval | Modal: exact commands, network policy, limits; Approve/Deny |
| Cleanup | Checklist with verified ticks; failure shows manual steps |
| Error | Plain-language cause + next action + trace ID |

## 14. Time Display Rules
- Absolute timestamps with timezone abbreviation/offset and, on hover, UTC.
- Relative time ("2 days ago") always paired with absolute on detail views.
- User-configurable timezone; default system timezone.

## 15. Accessibility & Responsiveness
WCAG 2.1 AA, keyboard navigation, ARIA live regions for streaming status, reduced-motion support; layout responsive down to tablet; desktop-first.
