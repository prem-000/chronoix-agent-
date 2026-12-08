/* eslint-disable */
/**
 * AUTO-GENERATED FROM contracts/*.schema.json.
 * Do not edit manually. Run: npm run contracts:generate
 */

// --- Source: contracts/audit-event.schema.json ---
export interface AuditEvent {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  id: string;
  seq: number;
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  timestamp_utc: string;
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  timestamp_local: string;
  /**
   * IANA timezone name.
   */
  timezone: string;
  trace_id: string;
  actor: {
    type: "user" | "agent" | "system";
    id: string;
  };
  action:
    | "workspace.authorized"
    | "workspace.revoked"
    | "workspace.integrity_verified"
    | "workspace.integrity_mismatch"
    | "fs.read"
    | "fs.list"
    | "fs.access_denied"
    | "fs.write_denied"
    | "github.request"
    | "llm.request"
    | "experiment.started"
    | "experiment.finished"
    | "cleanup.started"
    | "cleanup.verified"
    | "cleanup.failed"
    | "memory.write"
    | "memory.delete"
    | "settings.changed"
    | "permission.granted"
    | "permission.revoked"
    | "api.request_denied";
  target: string;
  outcome: "allowed" | "denied" | "error";
  details: {
    [k: string]: unknown | undefined;
  };
  prev_hash: string;
  hash: string;
}

// --- Source: contracts/error.schema.json ---
export interface ApiErrorEnvelope {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  error: {
    code:
      | "validation_error"
      | "unauthorized"
      | "forbidden_path"
      | "write_denied"
      | "workspace_not_found"
      | "github_rate_limited"
      | "github_unavailable"
      | "llm_unavailable"
      | "schema_violation"
      | "experiment_not_approved"
      | "sandbox_failed"
      | "cleanup_failed"
      | "ownership_unclear"
      | "not_found"
      | "conflict"
      | "internal_error";
    message: string;
    trace_id: string;
    details?: {
      [k: string]: unknown | undefined;
    };
  };
}

// --- Source: contracts/workspace-authorize-request.schema.json ---
export interface WorkspaceAuthorizeRequest {
  path: string;
  name?: string;
  aliases?: string[];
}

// --- Source: contracts/workspace.schema.json ---
export interface WorkspaceRecord {
  id: string;
  name: string;
  root_path: string;
  canonical_root: string;
  status: "authorized" | "revoked";
  tree_hash: string;
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  authorized_at: string;
  revoked_at: string | null;
  metadata: {
    [k: string]: unknown | undefined;
  };
}

// --- Source: contracts/workspace-index.schema.json ---
export interface WorkspaceIndex {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  workspace_id: string;
  status: "not_indexed" | "indexing" | "indexed";
  indexed_at:
    | {
        /**
         * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
         */
        value: string;
        /**
         * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
         */
        retrieved_at: string;
        source_url?: string;
      }
    | Unavailable;
  stack: string[];
  file_count: number;
  dependencies: {
    name: string;
    version?: string;
    source: string;
  }[];
  summary: string | Unavailable;
  chunk_count?: number;
  stack_details?: {
    [k: string]: unknown | undefined;
  };
  dependency_graph?: {
    [k: string]: unknown | undefined;
  };
  architecture_summary?: {
    [k: string]: unknown | undefined;
  };
}
/**
 * Marks data that could not be retrieved. Never guess.
 */
export interface Unavailable {
  status: "unavailable";
  reason: string;
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  attempted_at?: string;
}

// --- Source: contracts/project-discovery-result.schema.json ---
export type NullableString = string | null;
export type ProjectMatchMethod =
  | "exact_workspace_name"
  | "case_insensitive_workspace_name"
  | "exact_folder_name"
  | "case_insensitive_folder_name"
  | "exact_manifest_name"
  | "case_insensitive_manifest_name"
  | "exact_alias"
  | "case_insensitive_alias"
  | "normalized_name"
  | "readme_heading"
  | "explicit_workspace_id"
  | "single_authorized_workspace"
  | "none";

export interface ProjectDiscoveryResult {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  status: "FOUND" | "MULTIPLE_MATCHES" | "NOT_FOUND" | "ACCESS_DENIED" | "INVALID_PATH";
  projectName: NullableString;
  workspaceId: string | null;
  projectRoot: NullableString;
  detectedLanguage: NullableString;
  detectedFramework: NullableString;
  projectType: NullableString;
  matchMethod: ProjectMatchMethod;
  matchScore: number;
  evidenceFiles: string[];
  candidateProjects: ProjectDiscoveryCandidate[];
  warnings: string[];
}
export interface ProjectDiscoveryCandidate {
  workspaceId: string;
  workspaceName: string;
  projectName: string;
  projectRoot: string;
  matchMethod: ProjectMatchMethod;
  matchScore: number;
  detectedLanguage: NullableString;
  detectedFramework: NullableString;
  projectType: NullableString;
  evidenceFiles: string[];
}

// --- Source: contracts/conversation.schema.json ---
export interface Conversation {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  id: string;
  title: string;
  workspace_id: string | null;
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  created_at: string;
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  updated_at: string;
}

// --- Source: contracts/conversation-message.schema.json ---
export interface ConversationMessage {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  id: string;
  conversation_id: string;
  role: "user" | "assistant";
  content: string;
  metadata: {
    [k: string]: unknown | undefined;
  };
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  created_at: string;
}

// --- Source: contracts/plan-step.schema.json ---
export interface PlanStep {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  step_id: string;
  index: number;
  title: string;
  description?: string;
  agent: "planner" | "workspace" | "research" | "execution" | "evaluation" | "memory" | "visualization" | "system";
  status: "pending" | "in_progress" | "completed" | "failed" | "blocked" | "skipped" | "not_executed" | "not_verified";
  depends_on?: string[];
  evidence_refs?: string[];
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  started_at?: string;
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  completed_at?: string;
  error?: string;
}

// --- Source: contracts/plan.schema.json ---
export interface Plan {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  plan_id: string;
  conversation_id: string;
  task_id: string;
  goal: string;
  status: "draft" | "active" | "completed" | "failed" | "cancelled";
  steps: PlanStep[];
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  created_at: string;
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  updated_at: string;
}
export interface PlanStep {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  step_id: string;
  index: number;
  title: string;
  description?: string;
  agent: "planner" | "workspace" | "research" | "execution" | "evaluation" | "memory" | "visualization" | "system";
  status: "pending" | "in_progress" | "completed" | "failed" | "blocked" | "skipped" | "not_executed" | "not_verified";
  depends_on?: string[];
  evidence_refs?: string[];
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  started_at?: string;
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  completed_at?: string;
  error?: string;
}

// --- Source: contracts/stream-event.schema.json ---
export interface StreamEvent {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  event_id: string;
  seq?: number;
  event_type:
    | "conversation.created"
    | "plan.created"
    | "plan.updated"
    | "task.started"
    | "step.started"
    | "step.progress"
    | "step.completed"
    | "step.failed"
    | "agent.started"
    | "agent.completed"
    | "agent.failed"
    | "evidence.added"
    | "approval.requested"
    | "message.partial"
    | "message.delta"
    | "message.final"
    | "message.completed"
    | "run.completed"
    | "run.failed"
    | "run.cancelled"
    | "research.started"
    | "research.query.started"
    | "research.query.completed"
    | "repository.discovered"
    | "repository.inspected"
    | "evidence.verified"
    | "research.partial"
    | "research.completed"
    | "research.failed"
    | "evaluation.started"
    | "evaluation.case.started"
    | "evaluation.case.completed"
    | "evaluation.case.failed"
    | "evaluation.metric.calculated"
    | "evaluation.regression.detected"
    | "evaluation.completed"
    | "evaluation.failed"
    | "task.completed"
    | "task.failed"
    | "task.cancelled";
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  timestamp: string;
  conversation_id: string;
  run_id?: string;
  task_id?: string;
  plan_id?: string;
  trace_id?: string;
  payload: {
    [k: string]: unknown | undefined;
  };
}

// --- Source: contracts/chat-request.schema.json ---
export interface ChatRequest {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  conversation_id?: string;
  message: {
    content: string;
  };
  workspace_context?: {
    workspace_id: string;
    focus_paths?: string[];
  };
  metadata?: {
    trace_id?: string;
    freshness_days?: number;
    use_memory?: boolean;
    [k: string]: unknown | undefined;
  };
}

// --- Source: contracts/chat-response.schema.json ---
export interface ChatResponse {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  message_id: string;
  conversation_id: string;
  plan_id?: string;
  message: {
    role: "assistant";
    content: string;
  };
  evidence_refs: EvidenceRef[];
  diagram_id?: string;
  metadata: {
    /**
     * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
     */
    created_at: string;
    trace_id?: string;
    [k: string]: unknown | undefined;
  };
}
export interface EvidenceRef {
  evidence_id: string;
  /**
   * file:line range, URL fragment, or log offset
   */
  locator?: string;
  note?: string;
}

// --- Source: contracts/diagram.schema.json ---
export interface Diagram {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  diagram_id: string;
  version: number;
  diagram_type:
    | "architecture"
    | "dependency"
    | "sequence"
    | "data_flow"
    | "component"
    | "module"
    | "research_comparison"
    | "agent_execution";
  title: string;
  conversation_id?: string | null;
  workspace_id?: string | null;
  source_tree_hash?: string | null;
  report_id?: string | null;
  renderer_preference?: "react_flow" | "mermaid";
  layout_mode?: "TB" | "LR" | "TREE" | "LAYERED" | "HIERARCHICAL";
  mermaid_source?: string;
  nodes: {
    id: string;
    label: string;
    node_type:
      | "application"
      | "module"
      | "service"
      | "package"
      | "database"
      | "datastore"
      | "entrypoint"
      | "agent"
      | "tool"
      | "external_api"
      | "external"
      | "group";
    description?: string;
    verification_status?: "Verified" | "Inferred" | "Unverified" | "Unavailable" | "Conflicting";
    conflict_note?: string;
    collapsed?: boolean;
    group_id?: string;
    parent_id?: string;
    evidence_refs: EvidenceRef[];
    layout?: {
      x?: number;
      y?: number;
      width?: number;
      height?: number;
    };
    metadata?: {
      [k: string]: unknown | undefined;
    };
  }[];
  edges: {
    id: string;
    source: string;
    target: string;
    relationship: "depends_on" | "imports" | "calls" | "reads" | "writes" | "contains" | "triggers";
    label?: string;
    verification_status?: "Verified" | "Inferred" | "Unverified" | "Unavailable" | "Conflicting";
    conflict_note?: string;
    evidence_refs: EvidenceRef[];
    metadata?: {
      [k: string]: unknown | undefined;
    };
  }[];
  groups?: {
    id: string;
    label: string;
    parent_id?: string;
    collapsed?: boolean;
  }[];
  evidence_store?: {
    evidence_id: string;
    file_path?: string;
    line_start?: number;
    line_end?: number;
    source_url?: string;
    /**
     * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
     */
    retrieved_at: string;
    note?: string;
  }[];
  renderer_hints?: {
    direction?: "TB" | "BT" | "LR" | "RL";
    algorithm?: string;
    [k: string]: unknown | undefined;
  };
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  created_at: string;
}
export interface EvidenceRef {
  evidence_id: string;
  /**
   * file:line range, URL fragment, or log offset
   */
  locator?: string;
  note?: string;
}

// --- Source: contracts/run.schema.json ---
export interface OrchestrationRun {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  run_id: string;
  conversation_id: string;
  workspace_id?: string | null;
  plan_id?: string | null;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  user_request: string;
  error?: string | null;
  state?: {
    [k: string]: unknown | undefined;
  };
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  created_at: string;
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  updated_at: string;
  completed_at?: string | null;
}

// --- Source: contracts/llm-request.schema.json ---
export interface LLMRequest {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  model?: string;
  /**
   * @minItems 1
   */
  messages: [
    {
      role: "system" | "user" | "assistant";
      content: string;
    },
    ...{
      role: "system" | "user" | "assistant";
      content: string;
    }[]
  ];
  temperature?: number;
  max_tokens?: number;
  timeout_ms?: number;
  trace_id?: string;
}

// --- Source: contracts/llm-response.schema.json ---
export interface LLMResponse {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  provider_id: string;
  model: string;
  content: string;
  finish_reason?: "stop" | "length" | "cancelled" | "fallback_evidence_only" | "error";
  usage: {
    tokens_in: number;
    tokens_out: number;
  };
  latency_ms: number;
  attempted_providers: string[];
}

// --- Source: contracts/model-config.schema.json ---
export interface ModelConfig {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  provider_id: string;
  model: string;
  base_url: string;
  enabled: boolean;
  priority?: number;
  timeout_ms?: number;
  max_retries?: number;
  supports_streaming?: boolean;
}

// --- Source: contracts/github-repository.schema.json ---
export interface GitHubRepository {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  full_name: string;
  owner: string;
  name: string;
  html_url: string;
  description?: string | null;
  visibility: "public" | "private";
  archived: boolean;
  default_branch: string;
  primary_language?: string | null;
  languages?: {
    [k: string]: number | undefined;
  };
  license?: string | null;
  stars: number;
  forks: number;
  open_issues?: number;
  topics?: string[];
  timestamps: {
    /**
     * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
     */
    searchedAt: string;
    repositoryCreatedAt:
      | {
          /**
           * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
           */
          value: string;
          /**
           * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
           */
          retrieved_at: string;
          source_url?: string;
        }
      | Unavailable;
    repositoryUpdatedAt:
      | {
          /**
           * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
           */
          value: string;
          /**
           * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
           */
          retrieved_at: string;
          source_url?: string;
        }
      | Unavailable;
    repositoryPushedAt:
      | {
          /**
           * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
           */
          value: string;
          /**
           * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
           */
          retrieved_at: string;
          source_url?: string;
        }
      | Unavailable;
    lastCommitAt:
      | {
          /**
           * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
           */
          value: string;
          /**
           * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
           */
          retrieved_at: string;
          source_url?: string;
        }
      | Unavailable;
    /**
     * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
     */
    retrievedAt: string;
  };
  freshness: {
    classification: "Recently active" | "Active" | "Stale" | "Archived" | "Unknown";
    days_since_push: number | null;
    reason: string;
  };
}
/**
 * Marks data that could not be retrieved. Never guess.
 */
export interface Unavailable {
  status: "unavailable";
  reason: string;
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  attempted_at?: string;
}

// --- Source: contracts/github-search-request.schema.json ---
export interface GitHubSearchRequest {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  query: string;
  required_technologies?: string[];
  optional_technologies?: string[];
  max_repositories?: number;
  include_private?: boolean;
  authorized_private_repos?: string[];
  weights?: {
    relevance?: number;
    implementation?: number;
    freshness?: number;
    maintenance?: number;
    completeness?: number;
  };
}

// --- Source: contracts/github-search-result.schema.json ---
export interface GitHubSearchResult {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  query: string;
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  searched_at: string;
  total_count: number;
  incomplete_results: boolean;
  repositories: GitHubRepository[];
}
export interface GitHubRepository {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  full_name: string;
  owner: string;
  name: string;
  html_url: string;
  description?: string | null;
  visibility: "public" | "private";
  archived: boolean;
  default_branch: string;
  primary_language?: string | null;
  languages?: {
    [k: string]: number | undefined;
  };
  license?: string | null;
  stars: number;
  forks: number;
  open_issues?: number;
  topics?: string[];
  timestamps: {
    /**
     * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
     */
    searchedAt: string;
    repositoryCreatedAt:
      | {
          /**
           * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
           */
          value: string;
          /**
           * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
           */
          retrieved_at: string;
          source_url?: string;
        }
      | Unavailable;
    repositoryUpdatedAt:
      | {
          /**
           * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
           */
          value: string;
          /**
           * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
           */
          retrieved_at: string;
          source_url?: string;
        }
      | Unavailable;
    repositoryPushedAt:
      | {
          /**
           * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
           */
          value: string;
          /**
           * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
           */
          retrieved_at: string;
          source_url?: string;
        }
      | Unavailable;
    lastCommitAt:
      | {
          /**
           * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
           */
          value: string;
          /**
           * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
           */
          retrieved_at: string;
          source_url?: string;
        }
      | Unavailable;
    /**
     * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
     */
    retrievedAt: string;
  };
  freshness: {
    classification: "Recently active" | "Active" | "Stale" | "Archived" | "Unknown";
    days_since_push: number | null;
    reason: string;
  };
}
/**
 * Marks data that could not be retrieved. Never guess.
 */
export interface Unavailable {
  status: "unavailable";
  reason: string;
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  attempted_at?: string;
}

// --- Source: contracts/github-evidence.schema.json ---
export interface GitHubEvidence {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  evidence_id: string;
  repository: string;
  technology: string;
  strength:
    "dependency_manifest" | "lockfile_entry" | "source_usage" | "config_file" | "readme_mention" | "discovery_only";
  status: "verified" | "weak" | "unverified" | "unavailable";
  source_url: string;
  file_path: string;
  line_range?: string | null;
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  retrieved_at: string;
  claim: string;
}

// --- Source: contracts/github-compatibility.schema.json ---
export interface GitHubCompatibility {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  repository: string;
  overall_status: "Compatible" | "Partially compatible" | "Incompatible" | "Insufficient evidence";
  dimensions: {
    language: "Compatible" | "Partially compatible" | "Incompatible" | "Insufficient evidence";
    framework: "Compatible" | "Partially compatible" | "Incompatible" | "Insufficient evidence";
    runtime: "Compatible" | "Partially compatible" | "Incompatible" | "Insufficient evidence";
    dependency: "Compatible" | "Partially compatible" | "Incompatible" | "Insufficient evidence";
    architecture: "Compatible" | "Partially compatible" | "Incompatible" | "Insufficient evidence";
    integration_complexity: "Low" | "Medium" | "High" | "Unknown";
    version_constraints: "Compatible" | "Partially compatible" | "Incompatible" | "Insufficient evidence";
  };
  notes: string[];
}

// --- Source: contracts/github-comparison.schema.json ---
export interface GitHubComparison {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  scoring_version: string;
  weights: {
    relevance: number;
    implementation: number;
    freshness: number;
    maintenance: number;
    completeness: number;
  };
  entries: {
    repository: string;
    total_score: number;
    breakdown: {
      relevance: number;
      implementation: number;
      freshness: number;
      maintenance: number;
      completeness: number;
    };
  }[];
}

// --- Source: contracts/github-research-report.schema.json ---
export interface GitHubResearchReport {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  report_id: string;
  conversation_id?: string | null;
  run_id?: string | null;
  query: string;
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  searched_at: string;
  /**
   * IANA timezone name.
   */
  timezone: string;
  queries_executed: string[];
  discovered_count: number;
  inspected_count: number;
  incomplete_results: boolean;
  incomplete_reason?: string | null;
  repositories: GitHubRepository[];
  evidence: GitHubEvidence[];
  compatibility: GitHubCompatibility[];
  comparison: GitHubComparison;
  recommendations: {
    repository: string;
    rationale: string;
    caveats: string[];
  }[];
  uncertainties: string[];
}
export interface GitHubRepository {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  full_name: string;
  owner: string;
  name: string;
  html_url: string;
  description?: string | null;
  visibility: "public" | "private";
  archived: boolean;
  default_branch: string;
  primary_language?: string | null;
  languages?: {
    [k: string]: number | undefined;
  };
  license?: string | null;
  stars: number;
  forks: number;
  open_issues?: number;
  topics?: string[];
  timestamps: {
    /**
     * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
     */
    searchedAt: string;
    repositoryCreatedAt:
      | {
          /**
           * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
           */
          value: string;
          /**
           * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
           */
          retrieved_at: string;
          source_url?: string;
        }
      | Unavailable;
    repositoryUpdatedAt:
      | {
          /**
           * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
           */
          value: string;
          /**
           * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
           */
          retrieved_at: string;
          source_url?: string;
        }
      | Unavailable;
    repositoryPushedAt:
      | {
          /**
           * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
           */
          value: string;
          /**
           * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
           */
          retrieved_at: string;
          source_url?: string;
        }
      | Unavailable;
    lastCommitAt:
      | {
          /**
           * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
           */
          value: string;
          /**
           * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
           */
          retrieved_at: string;
          source_url?: string;
        }
      | Unavailable;
    /**
     * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
     */
    retrievedAt: string;
  };
  freshness: {
    classification: "Recently active" | "Active" | "Stale" | "Archived" | "Unknown";
    days_since_push: number | null;
    reason: string;
  };
}
/**
 * Marks data that could not be retrieved. Never guess.
 */
export interface Unavailable {
  status: "unavailable";
  reason: string;
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  attempted_at?: string;
}
export interface GitHubEvidence {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  evidence_id: string;
  repository: string;
  technology: string;
  strength:
    "dependency_manifest" | "lockfile_entry" | "source_usage" | "config_file" | "readme_mention" | "discovery_only";
  status: "verified" | "weak" | "unverified" | "unavailable";
  source_url: string;
  file_path: string;
  line_range?: string | null;
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  retrieved_at: string;
  claim: string;
}
export interface GitHubCompatibility {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  repository: string;
  overall_status: "Compatible" | "Partially compatible" | "Incompatible" | "Insufficient evidence";
  dimensions: {
    language: "Compatible" | "Partially compatible" | "Incompatible" | "Insufficient evidence";
    framework: "Compatible" | "Partially compatible" | "Incompatible" | "Insufficient evidence";
    runtime: "Compatible" | "Partially compatible" | "Incompatible" | "Insufficient evidence";
    dependency: "Compatible" | "Partially compatible" | "Incompatible" | "Insufficient evidence";
    architecture: "Compatible" | "Partially compatible" | "Incompatible" | "Insufficient evidence";
    integration_complexity: "Low" | "Medium" | "High" | "Unknown";
    version_constraints: "Compatible" | "Partially compatible" | "Incompatible" | "Insufficient evidence";
  };
  notes: string[];
}
export interface GitHubComparison {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  scoring_version: string;
  weights: {
    relevance: number;
    implementation: number;
    freshness: number;
    maintenance: number;
    completeness: number;
  };
  entries: {
    repository: string;
    total_score: number;
    breakdown: {
      relevance: number;
      implementation: number;
      freshness: number;
      maintenance: number;
      completeness: number;
    };
  }[];
}

// --- Source: contracts/evaluation-case.schema.json ---
export interface EvaluationCase {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  case_id: string;
  category:
    | "workspace"
    | "question_answer"
    | "evidence"
    | "github_research"
    | "retrieval"
    | "agent_execution"
    | "security"
    | "diagrams";
  dataset_version: string;
  input: string;
  fixture_ref?: string;
  expected_facts: string[];
  expected_evidence_paths: string[];
  acceptable_criteria?: string[];
  unacceptable_claims: string[];
}

// --- Source: contracts/evaluation-dataset.schema.json ---
export interface EvaluationDataset {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  dataset_id: string;
  dataset_version: string;
  category:
    | "workspace"
    | "question_answer"
    | "evidence"
    | "github_research"
    | "retrieval"
    | "agent_execution"
    | "security"
    | "diagrams";
  description?: string;
  cases: EvaluationCase[];
}
export interface EvaluationCase {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  case_id: string;
  category:
    | "workspace"
    | "question_answer"
    | "evidence"
    | "github_research"
    | "retrieval"
    | "agent_execution"
    | "security"
    | "diagrams";
  dataset_version: string;
  input: string;
  fixture_ref?: string;
  expected_facts: string[];
  expected_evidence_paths: string[];
  acceptable_criteria?: string[];
  unacceptable_claims: string[];
}

// --- Source: contracts/evaluation-metric.schema.json ---
export interface EvaluationMetric {
  name: string;
  value: number;
  unit: "ratio" | "score" | "ms" | "count" | "usd";
  threshold_min?: number;
  threshold_max?: number;
  passed?: boolean;
}

// --- Source: contracts/evaluation-finding.schema.json ---
export interface EvaluationFinding {
  finding_id: string;
  severity: "critical" | "warning" | "info";
  category: string;
  case_id?: string;
  claim?: string;
  support_status?: "Supported" | "Partially supported" | "Unsupported" | "Contradicted" | "Unverifiable";
  evidence_refs?: string[];
  message: string;
}

// --- Source: contracts/evaluation-result.schema.json ---
export interface EvaluationCaseResult {
  case_id: string;
  passed: boolean;
  duration_ms: number;
  metrics: EvaluationMetric[];
  findings: EvaluationFinding[];
  evidence_refs?: string[];
}
export interface EvaluationMetric {
  name: string;
  value: number;
  unit: "ratio" | "score" | "ms" | "count" | "usd";
  threshold_min?: number;
  threshold_max?: number;
  passed?: boolean;
}
export interface EvaluationFinding {
  finding_id: string;
  severity: "critical" | "warning" | "info";
  category: string;
  case_id?: string;
  claim?: string;
  support_status?: "Supported" | "Partially supported" | "Unsupported" | "Contradicted" | "Unverifiable";
  evidence_refs?: string[];
  message: string;
}

// --- Source: contracts/evaluation-run.schema.json ---
export interface EvaluationRun {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  evaluation_id: string;
  conversation_id?: string | null;
  run_id?: string | null;
  status: "running" | "completed" | "failed";
  dataset_version: string;
  algorithm_version: string;
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  started_at: string;
  completed_at?: string | null;
}

// --- Source: contracts/evaluation-baseline.schema.json ---
export interface EvaluationBaseline {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  baseline_id: string;
  dataset_version: string;
  algorithm_version: string;
  metrics: {
    [k: string]: number | undefined;
  };
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  created_at: string;
}

// --- Source: contracts/evaluation-report.schema.json ---
export interface EvaluationReport {
  /**
   * Semver of the contract.
   */
  schema_version: string;
  evaluation_id: string;
  conversation_id?: string | null;
  run_id?: string | null;
  dataset_version: string;
  algorithm_version: string;
  passed: boolean;
  summary_metrics: EvaluationMetric[];
  results: EvaluationCaseResult[];
  findings: EvaluationFinding[];
  baseline_comparison?: {
    baseline_id: string;
    regressions: string[];
    deltas: {
      [k: string]: number | undefined;
    };
  } | null;
  duration_ms: number;
  limitations: string[];
  /**
   * RFC 3339 with offset. Must come from the runtime clock, never from an LLM.
   */
  created_at: string;
}
export interface EvaluationMetric {
  name: string;
  value: number;
  unit: "ratio" | "score" | "ms" | "count" | "usd";
  threshold_min?: number;
  threshold_max?: number;
  passed?: boolean;
}
export interface EvaluationCaseResult {
  case_id: string;
  passed: boolean;
  duration_ms: number;
  metrics: EvaluationMetric[];
  findings: EvaluationFinding[];
  evidence_refs?: string[];
}
export interface EvaluationFinding {
  finding_id: string;
  severity: "critical" | "warning" | "info";
  category: string;
  case_id?: string;
  claim?: string;
  support_status?: "Supported" | "Partially supported" | "Unsupported" | "Contradicted" | "Unverifiable";
  evidence_refs?: string[];
  message: string;
}

// --- Derived convenience type aliases ---
export type AuditAction = AuditEvent['action'];
export type AuditOutcome = AuditEvent['outcome'];
export type AuditActor = AuditEvent['actor'];
export type AuditActorType = AuditEvent['actor']['type'];
export type ErrorCode = ApiErrorEnvelope['error']['code'];
export type WorkspaceStatus = WorkspaceRecord['status'];
export type ProjectDiscoveryStatus = ProjectDiscoveryResult['status'];
