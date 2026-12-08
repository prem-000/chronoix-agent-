# Chronix — GitHub Integration

Chronix uses GitHub **strictly read-only** to discover and assess open-source repositories. Endpoint names and limits below reflect GitHub's REST API as understood at the time of writing; **verify against current GitHub docs during implementation** and record the verification date in `DECISIONS.md`.

## 1. Principles
1. Read-only: Chronix never creates, edits, forks, stars, comments on, or deletes anything on GitHub.
2. Minimum privilege: use the narrowest credential that works.
3. Every metadata field comes from an API response with a retrieval timestamp, or is `unavailable`.
4. Respect rate limits; cache with conditional requests.

## 2. Authentication Options
| Mode | Use | Scopes / permissions | Notes |
|------|-----|----------------------|-------|
| **Unauthenticated** | Quick trial | none | Very low rate limits; degraded experience |
| **Fine-grained PAT (recommended for local)** | Public-repo research | Public repositories, read-only; no write permissions | User-supplied; stored in OS keychain |
| **OAuth device flow** | Friendlier sign-in for local app | Minimal/no scopes for public data | No client secret needed in a local app |
| **Private-repo research (optional, P2)** | Only if user explicitly opts in | Contents: read, Metadata: read on selected repos | Separate toggle with extra warnings |

Credentials: stored in the OS keychain or encrypted local store; never written to memory records, logs, prompts, or diagnostics. Redacted in all audit events.

## 3. Read-Only Operations Allow-List

| Purpose | Endpoint (REST) | Used for |
|---------|-----------------|----------|
| Repository search | `GET /search/repositories` | Discovery with `q`, `sort`, `order`, `per_page`, `page` |
| Repository details | `GET /repos/{owner}/{repo}` | stars, forks, open issues, license, `pushed_at`, `updated_at`, archived flag, default branch |
| Latest commit | `GET /repos/{owner}/{repo}/commits?per_page=1` | Latest commit date |
| Latest release | `GET /repos/{owner}/{repo}/releases/latest` | Release version and date (404 → `no_releases`) |
| Tags (fallback) | `GET /repos/{owner}/{repo}/tags` | Version when no releases |
| Contents (manifests) | `GET /repos/{owner}/{repo}/contents/{path}` | `package.json`, lockfiles, LICENSE |
| README | `GET /repos/{owner}/{repo}/readme` | Evidence text |
| Languages | `GET /repos/{owner}/{repo}/languages` | Stack match |
| Dependency graph SBOM | `GET /repos/{owner}/{repo}/dependency-graph/sbom` | Dependency info (availability varies) |
| Advisories (repo) | `GET /repos/{owner}/{repo}/security-advisories` | Published advisories |
| Advisories (global) | `GET /advisories` | Match dependency versions against known advisories |
| Issues/PR activity | `GET /repos/{owner}/{repo}/issues?state=all&since=` | Issue activity metrics |
| Rate limit | `GET /rate_limit` | Budget awareness |

Any endpoint not on this list is blocked by the GitHub client (method + path allow-list). **Only `GET` is permitted.**

## 4. Search Construction

### 4.1 Query building
`q` = keywords + qualifiers, e.g.:
```
q=agent workflow orchestration language:typescript pushed:>=2026-11-26 archived:false license:mit
sort=updated order=desc per_page=30
```

### 4.2 Freshness → qualifier mapping
| UI choice | Qualifier (computed from search time, UTC) |
|-----------|---------------------------------------------|
| Last 24 hours | `pushed:>={now-24h}` |
| Last 7 days | `pushed:>={now-7d}` |
| Last 30 days | `pushed:>={now-30d}` |
| Last 90 days | `pushed:>={now-90d}` |
| Custom range | `pushed:{from}..{to}` |
| Most relevant | no date qualifier; use `sort` omitted (best match) |

### 4.3 `pushed_at` vs `updated_at`
- `pushed_at` = latest push to the repository (code activity).
- `updated_at` = any repository update, including non-code changes (e.g., stars, metadata).
- Chronix filters by `pushed` and **displays both**, plus the actual latest commit and release dates, so users see recent *code* activity, not just general activity.

### 4.4 Limits to design around
- Search API has a separate, lower rate limit than core REST and returns a bounded number of results per query; Chronix issues multiple narrower queries rather than paging deeply.
- Secondary rate limits: serialize bursts, add jitter.

## 5. Per-Repository Enrichment Pipeline
```mermaid
flowchart LR
  S[Search result] --> D[Repo details]
  D --> C[Latest commit]
  D --> R[Latest release / tags]
  D --> M[Manifests: package.json, lockfile, LICENSE]
  M --> L[License verification]
  M --> DP[Dependency info / SBOM]
  DP --> SEC[Advisory match]
  D --> ISS[Issue activity]
  C & R & L & SEC & ISS --> REC[(RepositoryCandidate + evidence_retrieved_at)]
```

Each step records its own `retrieved_at`. If a step fails, the field is `{"status":"unavailable","reason":"..."}`.

## 6. Caching & Rate Limiting
- Use `ETag` / `If-None-Match` conditional requests; 304 responses typically don't consume primary rate limit (verify).
- Cache TTL: repo details 1h, search results 15m (configurable); cached data still shows its original `retrieved_at`.
- Honor `x-ratelimit-remaining` / `x-ratelimit-reset` and `retry-after`.
- Research report notes `rate_limited: true` and `partial: true` if budget ran out.

## 7. Error Handling
| Status | Action |
|--------|--------|
| 304 | Use cache |
| 401/403 (auth) | Prompt re-auth; continue unauthenticated if user allows |
| 403/429 (rate) | Back off; partial result |
| 404 (releases) | Record `no_releases` (valid state) |
| 422 (bad query) | Fix qualifiers; log |
| 5xx | Retry with backoff (max 3) |

## 8. Audit & Privacy
Each GitHub request logs: timestamp, method, path (query redacted of any secrets), status, rate-limit remaining. Tokens never logged. Local source code is never sent to GitHub.

## 9. Security Findings Policy
- "Security findings" = advisories matched to the candidate's declared dependency versions + repository advisories.
- Absence of findings ≠ secure; displayed as "no known advisories found as of {timestamp}".
