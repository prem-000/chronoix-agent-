# Chronix — Memory Architecture

**Chronix accumulates and retrieves engineering knowledge. It does not retrain the underlying LLM.**

## 1. Memory Tiers

| Tier | Store | Lifetime | Contents |
|------|-------|----------|----------|
| **Task memory** | Redis | Minutes–hours (TTL) | Task state, checkpoints, intermediate results, caches |
| **Workspace memory** | SQLite (+ embeddings in pgvector) | Until workspace removed | Index metadata, project decisions, detected stack |
| **Permanent knowledge** | PostgreSQL + pgvector | Persistent, with revalidation | Validated findings, failed experiences, evaluation history |

## 2. Record Classes
| Class | Meaning | Reusable as fact? |
|-------|---------|-------------------|
| `validated` | Supported by reliable evidence and/or passing experiment | Yes, after currency check |
| `failed` | Experiment or approach failed, with reason | Yes, as a warning (never as success) |
| `unresolved` | Evidence unreliable or incomplete | No; hints only |
| `decision` | Project-specific decision made by user | Yes, scoped to project |

Failed experiments are **never** promoted to validated knowledge.

## 3. Memory Record Structure
```json
{
  "id": "mem_01H...",
  "class": "validated",
  "topic": "Agent workflow orchestration",
  "finding": "Stateful graph orchestration suits workflows needing checkpoints, bounded retries and conditional transitions.",
  "evidence_refs": ["ev_...", "exp_..."],
  "provenance": {"sources": ["https://..."], "created_by_task": "task_..."},
  "applies_to": {"language": "typescript", "packages": [{"name": "...", "version_range": "..."}]},
  "versions_observed": {"...": "..."},
  "confidence": {"basis": "experiment_passed", "evidence_count": 3},
  "created_at": "...",
  "last_verified": "...",
  "revalidate_after": "...",
  "expires_at": null,
  "reuse_condition": "Check framework version and project requirements before applying."
}
```
**Confidence** is an evidence basis (`experiment_passed`, `multiple_sources`, `single_source`, `user_confirmed`) with counts — **not an arbitrary LLM score**.

## 4. Provenance, Versions, Expiry
Mandatory fields: sources, task ID, timestamps, observed versions, `last_verified`, `revalidate_after` or `expires_at`.
Default revalidation: fast-moving topics (AI frameworks) 30 days; stable topics 180 days; configurable per topic.

## 5. Learning Pipeline
```mermaid
flowchart LR
  T[Task result] --> E[Extract candidate findings]
  E --> V{Evidence check}
  V -->|reliable + passed| VAL[validated]
  V -->|experiment failed| FAIL[failed + reason]
  V -->|weak| UNR[unresolved]
  VAL & FAIL & UNR --> S[Secret scan + PII scan]
  S --> D[Dedupe / merge with existing]
  D --> W[(Write memory + embeddings)]
```
- **Dedup/merge:** semantic similarity + same scope → update `last_verified`, append evidence; conflicts create a `conflicting` link rather than overwrite.
- **Human review:** borderline findings surface in Memory & Learning for approval.

## 6. Retrieval & Reuse
1. Hybrid retrieval (BM25 + vector) filtered by scope (language, package, project).
2. Rerank; apply **currency check**:
   - Recorded versions vs. current (fetch latest from sources).
   - `now > revalidate_after` → `stale`.
3. Outcomes: `current` → reuse + cite · `stale` → revalidate before use · `conflicting` → show both · `failed` → warn user.
4. Reused memory is labeled in the response ("Based on a finding last verified {date}").

## 7. Forgetting & Control
- User can view, edit, expire, delete any record; deletion is permanent and audited.
- Expired records are excluded from retrieval but may be archived.
- Per-project memory isolation; global memory contains only non-project-specific findings.

## 8. Privacy Rules
- Never store credentials, tokens, keys, or `.env` content.
- Do not store raw proprietary source in permanent knowledge; store abstractions and references (path + hash) instead.
- Secret scanner blocks writes on detection.

## 9. Evaluation of Memory Quality
- Reuse precision: % of reused findings that remained valid on revalidation.
- Staleness catch rate: stale entries detected before reuse.
- Impact: improvement in recommendation relevance on repeated task families.
