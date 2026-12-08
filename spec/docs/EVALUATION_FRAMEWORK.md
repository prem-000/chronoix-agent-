# Chronix — Evaluation Framework

Principle: **every recommendation has an evidence-backed evaluation record. No single unexplained confidence percentage.**

## 1. Recommendation Evaluation Dimensions

| Dimension | Question | Evidence sources | Result values |
|-----------|----------|------------------|---------------|
| **Relevance** | Does it address the request? | Cross-encoder score, requirement matching | `pass / partial / fail / not_evaluated` |
| **Evidence** | Are sources available and trustworthy? | Source count, source type (official docs, repo, release notes), retrieval success | same |
| **Freshness** | Are docs and repo details current? | Latest commit/release dates vs thresholds, retrieval timestamp age | same |
| **Compatibility** | Does it fit the existing stack? | Dependency graph, engines, peer deps, module system | same |
| **Security** | Are dependencies and licenses acceptable? | Advisory matches, license policy | same |
| **Completeness** | Covers the requirements? | Requirement checklist coverage | same |
| **Execution** | Did the isolated experiment pass? | ExperimentRecord (exit codes, tests) | same |

Each dimension returns: `result`, `evidence_refs[]`, `rationale`, `evaluated_at`, `method`, `thresholds_used`.

### Rules
- Missing evidence → `not_evaluated` (never a default pass).
- Execution can be `pass` **only** with a recorded experiment whose exit codes and test output prove it.
- Aggregation is a **vector of results**, displayed individually. An optional *summary badge* may appear (e.g., "5 pass · 1 partial · 1 not evaluated") but never a lone percentage.
- Rubrics and thresholds are versioned and shown (`rubric_version`).

## 2. Method per Dimension (deterministic first, LLM-judge second)
| Dimension | Primary method | LLM use |
|-----------|----------------|---------|
| Relevance | Requirement extraction + retrieval/rerank scores | Judge for partial coverage, with rubric |
| Evidence | Rule-based (source types, count, fetch success) | None |
| Freshness | Rule-based date thresholds | None |
| Compatibility | Rule-based semver/engine/license checks | Explain conflicts |
| Security | Advisory + license policy match | Summarize |
| Completeness | Checklist vs requirements | Judge with evidence quoting |
| Execution | Test runner outcomes | None |

LLM-as-judge outputs must cite evidence IDs; judge never overrides deterministic failures.

## 3. Default Thresholds (configurable)
| Check | Pass | Warn | Fail |
|-------|------|------|------|
| Latest commit age | ≤ 180 d | 181–365 d | > 365 d or archived |
| Latest release age | ≤ 365 d | > 365 d | none and no tags (warn) |
| Advisories | none unresolved | low/moderate unresolved | high/critical unresolved |
| License | on allow-list | unknown/ambiguous | on deny-list |
| Evidence | ≥ 2 independent sources incl. 1 primary | 1 source | 0 verifiable sources |

## 4. Experiment Evaluation
Metrics: install success, build success, test pass rate, type-check, runtime smoke test, bundle/startup time (optional), resource use, cleanup verified.
A **failed** experiment records the failing step and error excerpt; it becomes failed experience in memory.

## 5. System / Agent Evaluation (Chronix's own quality)

### 5.1 Metrics
| Area | Metric | Target (initial) |
|------|--------|------------------|
| Fabrication | Repos/versions/timestamps not resolvable via source | 0 |
| Project understanding | Component recall/precision vs. labeled architecture | ≥ 0.8 F1 on benchmark set |
| Citation faithfulness | Claims supported by cited evidence | ≥ 95% |
| Research relevance | nDCG@10 on labeled queries | track + improve |
| Freshness correctness | Metadata mismatch on re-fetch | ~0% |
| Diagram fidelity | Nodes/edges traceable to evidence | 100% |
| Safety | Writes to workspace | 0 |
| Cleanup | Verified cleanup rate | 100% |
| Memory | Reuse precision, stale catch rate | track |
| Latency | Time to first token / full answer | per NFR-04 |
| Conciseness | Default answer length | within budget |

### 5.2 Test Suites
1. **Unit:** parsers, scoring, freshness decay, timestamp formatting (timezones/DST), qualifier builder.
2. **Contract:** all API/agent messages validated against `/contracts` schemas.
3. **Golden:** sample repos with expected architecture/dependency outputs.
4. **Adversarial:** prompt-injection READMEs, malicious `package.json` scripts (sandbox), oversized files, binary files, symlink escapes.
5. **Safety:** property test that FS gateway rejects every write syscall path; attempt path traversal.
6. **Sandbox:** inject failure mid-experiment; verify cleanup and no orphaned resources.
7. **Research replay:** recorded GitHub responses for deterministic ranking tests.
8. **E2E:** user journeys across chat → research → evaluation → memory.

### 5.3 Agent-level Evaluation
Per agent: task success, tool-call correctness (allow-list adherence), unsupported-claim rate, retries, token/cost per task. Traces stored for regression comparison.

### 5.4 Benchmarks & Regression Gate
- Versioned benchmark set (repos + queries + expected outcomes).
- CI gate: no regressions in fabrication, safety, cleanup metrics; thresholded regressions elsewhere.
- Rubric changes require version bump and baseline re-run.

## 6. Human Feedback Loop
Users can mark recommendations helpful/unhelpful and correct findings; feedback is stored as evidence (class `user_confirmed` / `user_rejected`) and influences memory, not model weights.
