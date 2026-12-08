# Chronix — Project Vision

> **Chronix** is an evidence-driven, local-first engineering intelligence and continuous learning agent.
> It reads, researches, explains, evaluates and learns. **It does not silently modify the user's original projects.**

Document status: Frozen direction v1.0 · Last updated: 03 Dec 2026 (Asia/Kolkata)

## 1. Problem Statement

Engineers repeatedly face the same friction when starting or extending a project:

1. **Context gap.** General-purpose AI assistants do not truly understand the user's local codebase, stack and prior decisions.
2. **Stale knowledge.** LLMs recommend libraries from training memory. Versions, maintenance status and licenses change; recommendations silently go out of date.
3. **Unverifiable claims.** Recommendations arrive with an unexplained confidence level and no evidence, timestamps or test results.
4. **Risky tooling.** Agents that install packages or edit files directly in the user's repository can corrupt a working project.
5. **No institutional memory.** Lessons from past experiments (what worked, what failed, and why) are lost between sessions.

## 2. Vision

An engineer asks a question about a project or an idea. Chronix:

- **Understands** the local project (read-only).
- **Researches** current open-source solutions and records exactly *when* the search ran and *when* each repository was last active.
- **Recommends** an approach grounded in evidence.
- **Visualizes** the architecture, workflow or dependency tree using real analyzed data.
- **Evaluates** the recommendation across independent dimensions.
- **Experiments** in disposable sandboxes, then proves cleanup.
- **Learns** validated findings (and failures) for future tasks, with provenance and expiry.

## 3. Objectives

| # | Objective | Measure of success |
|---|-----------|--------------------|
| O1 | Accurate local project understanding | Architecture summary matches ground truth on a benchmark of sample repos |
| O2 | Time-stamped, current research | 100% of reports contain search timestamp + per-repo retrieval timestamps |
| O3 | Evidence-backed recommendations | Every recommendation links to ≥1 verified source; zero fabricated repos/versions |
| O4 | Safe experimentation | Zero writes to original project paths; cleanup verified on every experiment |
| O5 | Reusable learning | Retrieval of prior validated findings improves recommendation relevance on repeat tasks |
| O6 | Transparent evaluation | Per-dimension results displayed; no single opaque confidence score |

## 4. Non-Goals

- Chronix does **not** modify, refactor, or auto-install into the user's original projects.
- Chronix does **not** retrain or fine-tune the underlying LLM. Learning is knowledge accumulation and retrieval.
- Chronix is **not** a general code-generation IDE plugin in v1.
- Chronix does **not** store credentials or secrets in memory.

## 5. Target Users

| Persona | Needs | Chronix value |
|---------|-------|---------------|
| **Solo developer / indie hacker** | Choose libraries quickly without testing everything manually | Fast, evidence-backed shortlist with tested compatibility |
| **Tech lead / architect** | Understand unfamiliar repos; justify decisions | Architecture diagrams, dependency trees, audit trail |
| **Platform / DevEx engineer** | Track maintenance health, licenses, security of dependencies | Freshness, license and security evaluation per candidate |
| **AI / agent engineer** | Compare agent frameworks and orchestration patterns | Time-aware GitHub discovery and sandboxed experiment results |
| **Security-conscious teams** | Keep source code local | Local-first runtime, read-only access, explicit permissions |

## 6. Innovation

1. **Search time ≠ repository update time.** Every report shows both. A recently indexed repo is not necessarily recently maintained.
2. **Evidence-first evaluation.** Seven independent dimensions (relevance, evidence, freshness, compatibility, security, completeness, execution) with evidence per result.
3. **Read-only by construction.** Safety is architectural (read-only mounts, disposable containers), not a prompt instruction.
4. **Failure memory.** Failed experiments are retained as failed experience and never promoted to validated knowledge.
5. **Revalidating memory.** Knowledge carries version info, timestamps and revalidation rules; stale knowledge is re-checked before reuse.
6. **Diagrams from facts.** Diagrams are generated from analyzed project data, never invented components.

## 7. Guiding Principles

1. Read, research, explain, evaluate, learn — never silently modify.
2. Evidence over assertion.
3. Freshness is verified, not assumed.
4. User controls every decision that affects their project.
5. Honest uncertainty: unknown is displayed as unknown.

## 8. First Milestone

A working **local project analyzer** with concise, evidence-backed chat, **timestamped GitHub research**, and **architecture diagrams**. Isolated testing, evaluation and long-term memory follow (see `ROADMAP.md`).
