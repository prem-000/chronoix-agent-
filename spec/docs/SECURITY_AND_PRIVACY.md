# Chronix — Security and Privacy

## 1. Security Goals
1. Never modify user projects silently (integrity).
2. Keep local code and secrets private (confidentiality).
3. Contain untrusted code execution (isolation).
4. Provide verifiable evidence of what Chronix did (auditability).

## 2. Assets
Source code · secrets/credentials (user's and Chronix's API keys) · memory/knowledge base · audit logs · user's system resources.

## 3. Threat Model (STRIDE-oriented)

| # | Threat | Vector | Mitigation |
|---|--------|--------|------------|
| T1 | Silent modification of user files | Bug, prompt injection, tool misuse | Read-only FS Gateway; no write tools exist; OS-level read-only mounts for sandboxes; write attempts blocked + audited |
| T2 | Prompt injection | Malicious README, code comments, issues, web content | Content tagged as untrusted data; tool allow-lists per agent; no tool can perform destructive actions; human gates; output validation |
| T3 | Secret exfiltration | Agent sends `.env` content to LLM/GitHub | Default-ignore secret files; secret scanner + redaction before egress; egress policy; no network from agents to arbitrary hosts |
| T4 | Path traversal / symlink escape | Crafted paths | Canonicalize paths; resolve symlinks and reject targets outside allow-list; deny special files |
| T5 | Malicious dependency in experiment | Install scripts, typosquats | Disposable container; non-root; dropped capabilities; resource limits; network policy; no host mounts except read-only snapshot; `--ignore-scripts` by default unless approved |
| T6 | Sandbox escape | Container vulnerabilities | No privileged mode; no Docker socket mount; seccomp default profile; user namespaces where available; keep Docker updated |
| T7 | Deleting wrong resources | Cleanup bug | Ownership by label (`chronix.experiment_id`, `chronix.owner`); delete only labeled resources; refuse when ownership unclear |
| T8 | Credential leakage in logs/memory | Verbose logging | Redaction layer; secret scanner on memory writes; tokens in OS keychain |
| T9 | Poisoned/stale memory | Bad finding reused | Provenance, currency checks, failed≠validated, user review |
| T10 | Supply-chain risk in Chronix itself | npm dependencies | Lockfile, `npm audit`, pinned versions, SBOM, provenance checks |
| T11 | Local API abuse | Other local processes / browser CSRF | Bind to `127.0.0.1`; per-session token; strict CORS/Origin checks; CSRF protection |
| T12 | Audit tampering | Local attacker/bug | Append-only log with hash chaining; periodic anchor/export |
| T13 | Resource exhaustion | Huge repos/zip bombs | File-size caps, depth limits, timeouts, container limits |
| T14 | LLM provider data exposure | Code sent externally | Egress policy modes; snippets-only default; per-workspace opt-in for full context |

## 3a. Permission Model
| Permission | Granted by | Scope | Revocable |
|------------|-----------|-------|-----------|
| Read workspace | User, per folder | Folder subtree, read-only | Yes |
| Network: GitHub | User (settings) | Allow-listed GET endpoints | Yes |
| Network: LLM provider | User (settings) | Per provider + egress mode | Yes |
| Run experiment | User, per experiment | Specific commands, network policy, resource caps | Per run |
| Write memory | Implicit for validated; approval for borderline | Memory store only | Yes (delete) |

Principle: permissions are explicit, scoped, visible in **Security & Audit**, and logged.

## 4. Filesystem Controls
- Access exclusively through the FS Gateway; no agent has a raw `fs` handle.
- Allow-list of canonical root paths; everything else denied.
- Default ignore: `.env*`, `*.pem`, `*.key`, `id_rsa*`, `.git/config` credentials, cloud credential dirs, `node_modules` (indexed as manifest only).
- Size/type limits; binary files skipped.
- Read operations logged by path + hash, not contents.
- Verification test: workspace tree hash before/after every task must match.

## 5. Sandbox Controls (Docker)
| Control | Setting |
|---------|---------|
| User | non-root |
| Capabilities | `--cap-drop=ALL` (add back only if required, documented) |
| Privilege | never `--privileged`; `no-new-privileges` |
| Mounts | workspace snapshot read-only or copied into container volume; no Docker socket; no home mounts |
| Network | default none; allow-list registry access only when installing; logged |
| Resources | CPU, memory, pids, disk, wall-time limits |
| Labels | `chronix.owner=chronix`, `chronix.experiment_id=<id>`, `chronix.created_at` |
| Lifecycle | create → run → collect → destroy; TTL reaper for orphans (labeled only) |

### Cleanup Verification
After destroy: query Docker for containers, volumes, networks, images (if built) carrying the experiment label → must be zero; remove temp directories created by Chronix and verify absence. Status: `verified` | `failed` | `ownership_unclear` (no deletion; user notified). **Never claim cleanup until verified.**

## 6. Secrets Management
- Chronix credentials: OS keychain (or encrypted store with user-provided key).
- Never in: memory records, prompts, logs, traces, exports, diagnostics, error messages.
- Secret scanner (pattern + entropy) runs on: outbound LLM payloads, memory writes, log lines.
- Detected secrets in user workspace are reported by file path only, never echoed.

## 7. Prompt Injection Defense in Depth
1. Delimit and label untrusted content; instruct models it is data only.
2. Agents have minimal tools; no tool can write to workspace, delete outside sandbox, or send arbitrary network requests.
3. High-impact actions need user confirmation through UI, not through model text.
4. Validate structured outputs against schemas; reject out-of-policy tool arguments.
5. Red-team test corpus in CI.

## 8. Privacy
- Local-first: indexes, memory (optionally), audit stored locally.
- No telemetry by default; any telemetry is opt-in, aggregate, content-free.
- Data egress modes: `local_only`, `snippets`, `full_context`.
- User can export and delete all data (workspace index, memory, audit, caches).
- Retention policy configurable; defaults: task memory TTL, audit retained until user purges.

## 9. Audit Log
Event types: `workspace.authorized`, `fs.read`, `fs.write_denied`, `github.request`, `llm.request`, `experiment.started/finished`, `cleanup.started/verified/failed`, `memory.write/delete`, `settings.changed`, `permission.granted/revoked`.
Fields: id, timestamp (UTC + local TZ), trace_id, actor (agent/user/system), action, target, outcome, `prev_hash`, `hash`. Schema: `contracts/audit-event.schema.json`.

## 10. Secure Development Practices
TypeScript strict; dependency pinning and review; SAST/secret scanning in CI; threat-model review on each major feature; security regression tests (see `EVALUATION_FRAMEWORK.md` §5.2).

## 11. Incident Handling
On detected write attempt, secret leak, or cleanup failure: stop task, surface alert in UI with specifics, preserve audit trail, give manual remediation steps. No automatic destructive remediation.
