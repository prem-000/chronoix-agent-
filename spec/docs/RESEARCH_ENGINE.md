# Chronix — Research Engine

Discovers current open-source solutions, enriches them with verified metadata, and ranks by **relevance + freshness + quality**. It never ranks "newest first" automatically.

## 1. Pipeline
```mermaid
flowchart TD
  A[Research request] --> B[Intent + query expansion]
  B --> C[Record search timestamp, TZ, filters]
  C --> D[Multi-query GitHub discovery]
  D --> E[Dedupe + normalize]
  E --> F[Enrichment]
  F --> G[Hard filters: archived, license, language]
  G --> H[Hybrid retrieval over READMEs/docs]
  H --> I[Fusion: RRF]
  I --> J[Diversity: MMR]
  J --> K[Cross-encoder rerank]
  K --> L[Score composition: relevance, freshness, quality]
  L --> M[Compatibility check]
  M --> N[ResearchReport]
```

## 2. Search Record (mandatory)
Every report begins with:
```json
{
  "search_timestamp": "2026-12-03T07:40:00Z",
  "local_time": "2026-12-03T13:10:00+05:30",
  "timezone": "Asia/Kolkata",
  "utc_offset": "+05:30",
  "query": "agent workflow orchestration",
  "filters": {"freshness": "last_30_days", "language": "typescript"}
}
```
(Values illustrative.) Timestamps come from the runtime clock, not from the LLM.

## 3. Query Expansion
- LLM proposes 3–6 query variants (synonyms, framework names, problem phrasing).
- Variants are recorded; expansion never injects unrequested filters silently.
- Workspace-aware: language and ecosystem inferred from the linked workspace (shown to the user and overridable).

## 4. Enrichment Fields
URL · owner/name · description · latest commit date · latest release version/date · `pushed_at` · `updated_at` · stars · forks · open issues · recent issue/PR activity · license (SPDX) · dependency info · security findings · archived flag · source links · `evidence_retrieved_at` per field group.

## 5. Retrieval & Ranking

### 5.1 Stages
| Stage | Method | Purpose |
|-------|--------|---------|
| Lexical | BM25 over README, description, topics | Exact term match |
| Semantic | pgvector embeddings | Meaning match |
| Fusion | Reciprocal Rank Fusion (RRF, k≈60) | Combine rankings robustly |
| Diversity | MMR | Avoid near-duplicate candidates |
| Rerank | Cross-encoder on top-K (e.g., K=30) | Precise relevance |

### 5.2 Score Composition
```
final = w_r * relevance + w_f * freshness + w_q * quality
```
Default weights (tunable, recorded in each report): `w_r=0.5, w_f=0.25, w_q=0.25`.

**Relevance:** cross-encoder score, normalized.

**Freshness:** decay on latest *commit* date (not search-index date):
`freshness = exp(-ln(2) * age_days / half_life_days)`, default half-life 90 days. Unknown date → freshness `unavailable`, excluded from score and flagged (not scored as 0 or 1).

**Quality:** composite of maintenance signals (release cadence, issue response activity), community signals (stars/forks, log-scaled), documentation presence, test presence, license clarity, absence of known advisories. Components are shown individually.

### 5.3 Guardrails
- Stars alone never dominate (log-scaled, capped weight).
- Archived repositories excluded by default (toggle).
- Candidates missing critical fields are labeled and cannot be "top recommendation" unless the user overrides.
- Weights are visible and adjustable in Research Explorer.

## 6. Freshness Controls
| Option | Behavior |
|--------|----------|
| Last 24h / 7d / 30d / 90d | Hard filter on `pushed` ≥ cutoff |
| Custom range | Hard filter on `pushed` between dates |
| Most relevant | No date filter; freshness remains a soft score component |

When a freshness filter returns too few candidates, Chronix reports it and offers to widen the window; it does not widen silently.

## 7. Compatibility Analysis
Inputs: workspace dependency graph + candidate manifest.
Checks: language/runtime version ranges (e.g., Node engines), peer dependency conflicts, license compatibility with project license, module system (ESM/CJS), framework fit.
Output per check: `pass | fail | warn | unknown` with evidence.

## 8. Evidence Snapshots
Raw API responses (trimmed) stored with hash and timestamp so every claim in a report is reproducible and auditable.

## 9. Output: ResearchReport
See `contracts/research-report.schema.json`. Sections: search record, candidates[], rejected[] with reasons, ranking explanation, caveats (rate limits, unavailable fields), source links.

## 10. Quality of the Engine (self-evaluation)
- Offline benchmark: queries with human-labeled relevant repos → nDCG@10, recall@30.
- Freshness correctness: sampled candidates re-fetched; metadata mismatch rate must be ~0.
- Fabrication test: any candidate not resolvable via the API fails the build.
