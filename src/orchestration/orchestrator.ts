import os from 'node:os';
import path from 'node:path';
import { Annotation, END, MemorySaver, START, StateGraph } from '@langchain/langgraph';
import type { BaseCheckpointSaver } from '@langchain/langgraph-checkpoint';
import type Database from 'better-sqlite3';
import type { AgentExecutionRecord } from '../agents/mastraAdapter.js';
import type {
  AutonomousCodingAgent,
  CodingAgentResult,
} from '../agents/coding/codingAgent.js';
import type { PlannerAgent } from '../agents/planner/plannerAgent.js';
import type { WorkspaceAgent } from '../agents/workspace/workspaceAgent.js';
import type { CommandExecutionResult } from '../execution/executionService.js';
import type { ContractValidator } from '../contracts/validator.js';
import type { ConversationService } from '../conversations/conversationService.js';
import {
  generateDependencyDiagram,
  generateResearchDiagram,
  generateWorkspaceArchitectureDiagram,
} from '../diagrams/generator/diagramGenerator.js';
import type { DiagramService } from '../diagrams/persistence/diagramService.js';
import type { DurableEventStore } from '../events/eventStore.js';
import type { WorkspaceIndexer } from '../intelligence/workspaceIndexer.js';
import type { LLMRouter } from '../llm/router/llmRouter.js';
import type {
  ModelInvocationRecord,
  ResearchService,
  SelectedRepository,
} from '../research/researchService.js';
import { isCliTaskRequest } from '../research/suitabilityGate.js';
import type {
  ConversationMessage,
  Diagram,
  GitHubResearchReport,
  LLMRequest,
  OrchestrationRun,
  Plan,
  ProjectDiscoveryCandidate,
  ProjectDiscoveryResult,
} from '../types/contracts.js';
import type { LocalProjectDiscoveryService } from '../workspace/localProjectDiscoveryService.js';
import type { WorkspaceService } from '../workspace/workspaceService.js';
import {
  validateCodingTaskCompletion,
  validatePlanCompletion,
} from './completionValidator.js';
import {
  type AnalysisScope,
  classifyUserRequest,
  type RequestClassification,
} from './requestClassifier.js';
import {
  SCHEMA_VERSION,
  createId,
  nowRuntimeTimestamp,
} from '../utils/runtime.js';

export interface EvidenceEntry {
  evidence_id: string;
  locator: string;
  note: string;
}

export interface PendingProjectSelection {
  original_user_request: string;
  requested_project_name: string | null;
  analysis_scopes: AnalysisScope[];
  constraints: string[];
  desired_outcome: string | null;
  candidates: ProjectDiscoveryCandidate[];
  run_id: string;
  created_at: string;
}

const SELECTION_STOP_WORDS = new Set([
  'the',
  'one',
  'use',
  'pick',
  'select',
  'choose',
  'project',
  'workspace',
  'please',
  'my',
  'option',
  'candidate',
  'number',
  'with',
  'from',
  'in',
  'at',
]);

const ORDINAL_WORDS: Record<string, number> = {
  first: 1,
  '1st': 1,
  second: 2,
  '2nd': 2,
  third: 3,
  '3rd': 3,
  fourth: 4,
  '4th': 4,
  fifth: 5,
  '5th': 5,
};

function findUnresolvedPendingSelection(
  messages: ConversationMessage[],
): PendingProjectSelection | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (!msg || msg.role !== 'assistant') continue;
    const meta = msg.metadata ?? {};
    if (meta.discovery_selection_resolved === true) {
      return null;
    }
    const pending = meta.pending_discovery_selection as PendingProjectSelection | undefined;
    if (pending && Array.isArray(pending.candidates) && pending.candidates.length > 0) {
      return pending;
    }
    const prevDiscovery = meta.project_discovery as ProjectDiscoveryResult | undefined;
    if (prevDiscovery?.status === 'FOUND') {
      return null;
    }
  }
  return null;
}

function matchCandidateFromUserReply(
  reply: string,
  candidates: ProjectDiscoveryCandidate[],
): ProjectDiscoveryCandidate | null {
  const trimmed = reply.trim();
  if (!trimmed || candidates.length === 0) return null;
  const lower = trimmed.toLowerCase();

  // 1. Explicit workspaceId match
  const byId = candidates.filter((c) => lower.includes(c.workspaceId.toLowerCase()));
  if (byId.length === 1) return byId[0]!;

  // 2. Ordinal or numeric index match (e.g., "2", "#1", "option 2", "second")
  const numOnly = /^\s*#?(\d+)\s*$/.exec(trimmed);
  if (numOnly?.[1]) {
    const idx = Number.parseInt(numOnly[1], 10) - 1;
    if (idx >= 0 && idx < candidates.length) return candidates[idx]!;
  }
  const explicitOption = /\b(?:option|choice|number|candidate|project|#)\s*#?(\d+)\b/i.exec(trimmed);
  if (explicitOption?.[1]) {
    const idx = Number.parseInt(explicitOption[1], 10) - 1;
    if (idx >= 0 && idx < candidates.length) return candidates[idx]!;
  }
  for (const [word, ordinal] of Object.entries(ORDINAL_WORDS)) {
    if (new RegExp(`\\b${word}\\b`, 'i').test(lower)) {
      const idx = ordinal - 1;
      if (idx >= 0 && idx < candidates.length) return candidates[idx]!;
    }
  }

  // 3. Path substring match
  const normReply = lower.replace(/\\/g, '/');
  const byPath = candidates.filter((c) => {
    const normRoot = c.projectRoot.replace(/\\/g, '/').toLowerCase();
    return normReply.includes(normRoot);
  });
  if (byPath.length === 1) return byPath[0]!;

  // 4. Unique distinguishing token match (workspaceName or path segments not shared by all candidates)
  const replyTokens = Array.from(
    new Set(
      lower
        .split(/[^a-z0-9_.-]+/)
        .filter((t) => t.length >= 2 && !SELECTION_STOP_WORDS.has(t)),
    ),
  );
  if (replyTokens.length > 0) {
    const candidateTokens = candidates.map((c) => {
      const segs = c.projectRoot.replace(/\\/g, '/').toLowerCase().split('/').filter(Boolean);
      const raw = [
        c.workspaceName.toLowerCase(),
        c.projectName.toLowerCase(),
        ...segs,
        path.basename(c.projectRoot).toLowerCase(),
      ];
      return new Set(raw);
    });

    const scored = candidates.map((c, idx) => {
      const set = candidateTokens[idx]!;
      let hits = 0;
      for (const tok of replyTokens) {
        const presentInOthers = candidateTokens.some((other, oIdx) => oIdx !== idx && other.has(tok));
        if (set.has(tok) && !presentInOthers) {
          hits += 1;
        }
      }
      return { candidate: c, hits };
    });

    const winners = scored.filter((s) => s.hits > 0).sort((a, b) => b.hits - a.hits);
    if (winners.length === 1 || (winners.length > 1 && winners[0]!.hits > winners[1]!.hits)) {
      return winners[0]!.candidate;
    }
  }

  return null;
}

function formatDiscoverySummaryLines(
  discovery: ProjectDiscoveryResult,
  scopes: string[],
  resolvedFromPending: boolean,
): string[] {
  const lines: string[] = [];
  lines.push('**Discovered Local Project**');
  lines.push(`- **Project:** ${discovery.projectName ?? 'unknown'}`);
  lines.push(`- **Workspace ID:** \`${discovery.workspaceId ?? 'unavailable'}\``);
  lines.push(`- **Project Root:** \`${discovery.projectRoot ?? 'unavailable'}\``);
  lines.push(`- **Language:** ${discovery.detectedLanguage ?? 'unknown'}`);
  lines.push(`- **Framework:** ${discovery.detectedFramework ?? 'none detected'}`);
  lines.push(`- **Project Type:** ${discovery.projectType ?? 'unknown'}`);
  lines.push(`- **Match Method:** \`${discovery.matchMethod}\` (score: ${discovery.matchScore}/100)`);
  if (discovery.evidenceFiles.length > 0) {
    lines.push(`- **Evidence Files:** ${discovery.evidenceFiles.map((f) => `\`${f}\``).join(', ')}`);
  }
  if (scopes.length > 0) {
    lines.push(`- **Preserved Analysis Scope:** ${scopes.join(', ')}`);
  }
  if (resolvedFromPending) {
    lines.push('- **Context:** Resolved from pending ambiguous selection without repeating original request.');
  }
  return lines;
}

function formatMultipleMatchesMessage(
  discovery: ProjectDiscoveryResult,
  pending: PendingProjectSelection | null,
): string {
  const target = discovery.projectName ? `"${discovery.projectName}"` : 'your request';
  const scopes = pending?.analysis_scopes ?? [];
  const lines: string[] = [
    `Multiple authorized local projects matched ${target}. Please choose the intended project by replying with its number (e.g. \`1\`) or workspace ID:`,
    '',
  ];
  discovery.candidateProjects.forEach((cand, idx) => {
    const tech = [cand.detectedLanguage, cand.detectedFramework].filter(Boolean).join(' / ') || 'stack undetected';
    lines.push(
      `${idx + 1}. **${cand.projectName}** (workspace \`${cand.workspaceId}\`, name: \`${cand.workspaceName}\`) — \`${cand.projectRoot}\` (${tech}, match: \`${cand.matchMethod}\`, score ${cand.matchScore}/100)`,
    );
  });
  if (scopes.length > 0) {
    lines.push('');
    lines.push(`Your original task and analysis scope (${scopes.join(', ')}) have been preserved—no need to repeat them.`);
  }
  return lines.join('\n');
}

function formatNotFoundMessage(discovery: ProjectDiscoveryResult, scopes: string[]): string {
  const target = discovery.projectName ? `"${discovery.projectName}"` : 'your request';
  const lines: string[] = [
    `No matching authorized local project was found for ${target}.`,
    '',
    `- **Discovery Status:** \`${discovery.status}\``,
    ...(scopes.length > 0 ? [`- **Requested Scopes:** ${scopes.join(', ')}`] : []),
    '- **Next Step:** Connect and authorize the project folder in read-only mode via the Dashboard **Workspace** page (`Authorize Read-Only`) or `POST /v1/workspaces`, then retry your request.',
    '- No project files were created or modified, and no workspace was invented.',
  ];
  return lines.join('\n');
}

function formatRejectedDiscoveryMessage(discovery: ProjectDiscoveryResult): string {
  const label = discovery.status === 'ACCESS_DENIED' ? 'Access denied' : 'Invalid path rejected';
  const detail = discovery.warnings[0] ?? 'The requested project reference could not be accessed safely.';
  return [
    `${label} during local project discovery (\`${discovery.status}\`).`,
    '',
    `- **Reason:** ${detail}`,
    '- Only explicitly authorized, safe local workspace directories owned by your session can be inspected.',
  ].join('\n');
}

const OrchestrationState = Annotation.Root({
  runId: Annotation<string>(),
  conversationId: Annotation<string>(),
  workspaceId: Annotation<string | null>(),
  explicitWorkspaceProvided: Annotation<boolean>(),
  ownerId: Annotation<string>(),
  traceId: Annotation<string>(),
  userRequest: Annotation<string>(),
  requestClassification: Annotation<RequestClassification | null>(),
  discoveryResult: Annotation<ProjectDiscoveryResult | null>(),
  pendingSelection: Annotation<PendingProjectSelection | null>(),
  resolvedFromPendingSelection: Annotation<boolean>(),
  plan: Annotation<Plan | null>(),
  findings: Annotation<string[]>(),
  evidenceItems: Annotation<EvidenceEntry[]>(),
  agentRecords: Annotation<AgentExecutionRecord[]>(),
  researchReport: Annotation<GitHubResearchReport | null>(),
  selectedRepository: Annotation<SelectedRepository | null>(),
  executionRecords: Annotation<CommandExecutionResult[]>(),
  modelInvocations: Annotation<ModelInvocationRecord[]>(),
  codingSummary: Annotation<Record<string, unknown> | null>(),
  diagram: Annotation<Diagram | null>(),
  providerMetadata: Annotation<Record<string, unknown> | null>(),
  finalResponse: Annotation<string>(),
  executionErrors: Annotation<string[]>(),
});

type GraphState = typeof OrchestrationState.State;

export interface OrchestratorDeps {
  db: Database.Database;
  conversations: ConversationService;
  planner: PlannerAgent;
  workspaceAgent: WorkspaceAgent;
  codingAgent?: AutonomousCodingAgent;
  eventStore: DurableEventStore;
  validator: ContractValidator;
  router?: LLMRouter;
  researchService?: ResearchService;
  diagramService?: DiagramService;
  workspaces?: WorkspaceService;
  discoveryService?: LocalProjectDiscoveryService;
  indexer?: WorkspaceIndexer;
  checkpointer?: BaseCheckpointSaver;
  maxConcurrentExecutions?: number;
  timezone?: string;
}

interface RunRow {
  run_id: string;
  conversation_id: string;
  workspace_id: string | null;
  plan_id: string | null;
  status: string;
  user_request: string;
  error: string | null;
  state_json: string;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

function rowToRun(row: RunRow): OrchestrationRun {
  return {
    schema_version: SCHEMA_VERSION,
    run_id: row.run_id,
    conversation_id: row.conversation_id,
    workspace_id: row.workspace_id,
    plan_id: row.plan_id,
    status: row.status as OrchestrationRun['status'],
    user_request: row.user_request,
    error: row.error,
    state: JSON.parse(row.state_json) as Record<string, unknown>,
    created_at: row.created_at,
    updated_at: row.updated_at,
    completed_at: row.completed_at,
  };
}

export class RunConflictError extends Error {
  readonly runId: string;
  constructor(runId: string) {
    super(`An active run is already in progress for this conversation (${runId})`);
    this.name = 'RunConflictError';
    this.runId = runId;
  }
}

export class RunNotFoundError extends Error {
  constructor(runId: string) {
    super(`Run not found: ${runId}`);
    this.name = 'RunNotFoundError';
  }
}

export class ChronixOrchestrator {
  private readonly deps: OrchestratorDeps;
  private readonly checkpointer: BaseCheckpointSaver;
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly activeCompletions = new Map<string, Promise<OrchestrationRun>>();
  private readonly maxConcurrentExecutions: number;
  private runningExecutions = 0;
  private readonly executionQueue: Array<() => void> = [];
  private readonly timezone: string;

  constructor(deps: OrchestratorDeps) {
    this.deps = deps;
    this.checkpointer = deps.checkpointer ?? new MemorySaver();
    this.maxConcurrentExecutions = Math.max(
      1,
      deps.maxConcurrentExecutions ?? Math.min(32, Math.max(4, os.cpus().length * 2)),
    );
    this.timezone = deps.timezone || 'UTC';
  }

  activeRunCount(): number {
    return this.activeControllers.size;
  }

  async drain(timeoutMs = 30_000): Promise<void> {
    if (this.activeCompletions.size === 0) return;
    const pending = Promise.allSettled([...this.activeCompletions.values()]);
    await Promise.race([
      pending,
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  }

  recoverInterruptedRuns(): number {
    const rows = this.deps.db
      .prepare(
        `SELECT * FROM runs WHERE status IN ('queued', 'running') ORDER BY created_at ASC`,
      )
      .all() as RunRow[];
    let recovered = 0;
    for (const row of rows) {
      if (this.activeControllers.has(row.run_id)) continue;
      recovered += 1;
      const ts = nowRuntimeTimestamp(this.timezone);
      this.deps.db
        .prepare(`UPDATE runs SET status = 'queued', updated_at = ? WHERE run_id = ?`)
        .run(ts.utc, row.run_id);
      this.deps.eventStore.publish({
        event_type: 'task.started',
        conversation_id: row.conversation_id,
        run_id: row.run_id,
        ...(row.plan_id ? { plan_id: row.plan_id } : {}),
        payload: { recovered: true, previous_status: row.status },
      });
      this.scheduleExecution({
        runId: row.run_id,
        conversationId: row.conversation_id,
        workspaceId: row.workspace_id,
        traceId: createId('task'),
        userRequest: row.user_request,
        wasQueued: true,
      });
    }
    return recovered;
  }

  private scheduleExecution(input: {
    runId: string;
    conversationId: string;
    workspaceId: string | null;
    traceId: string;
    userRequest: string;
    wasQueued: boolean;
  }): Promise<OrchestrationRun> {
    const controller = new AbortController();
    this.activeControllers.set(input.runId, controller);

    const completion = (async () => {
      const acquired = await this.acquireExecutionSlot(controller.signal);
      if (!acquired) {
        return this.getRun(input.runId);
      }
      try {
        if (input.wasQueued) {
          const startedAt = nowRuntimeTimestamp(this.timezone).utc;
          this.deps.db
            .prepare(
              `UPDATE runs SET status = 'running', updated_at = ? WHERE run_id = ? AND status = 'queued'`,
            )
            .run(startedAt, input.runId);
        }
        return await this.executeGraph(
          {
            runId: input.runId,
            conversationId: input.conversationId,
            workspaceId: input.workspaceId,
            traceId: input.traceId,
            userRequest: input.userRequest,
          },
          controller.signal,
        );
      } finally {
        this.releaseExecutionSlot();
      }
    })().finally(() => {
      this.activeControllers.delete(input.runId);
      this.activeCompletions.delete(input.runId);
    });

    this.activeCompletions.set(input.runId, completion);
    return completion;
  }

  private acquireExecutionSlot(signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) {
      return Promise.resolve(false);
    }
    if (this.runningExecutions < this.maxConcurrentExecutions) {
      this.runningExecutions += 1;
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      const onAbort = () => {
        const idx = this.executionQueue.indexOf(grant);
        if (idx >= 0) {
          this.executionQueue.splice(idx, 1);
        }
        resolve(false);
      };
      const grant = () => {
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) {
          this.releaseExecutionSlot();
          resolve(false);
          return;
        }
        resolve(true);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.executionQueue.push(grant);
    });
  }

  private releaseExecutionSlot(): void {
    const next = this.executionQueue.shift();
    if (next) {
      // Slot transfers directly to the next queued run without decrementing runningExecutions
      next();
      return;
    }
    this.runningExecutions = Math.max(0, this.runningExecutions - 1);
  }

  getRun(runId: string): OrchestrationRun {
    const row = this.deps.db
      .prepare('SELECT * FROM runs WHERE run_id = ?')
      .get(runId) as RunRow | undefined;
    if (!row) {
      throw new RunNotFoundError(runId);
    }
    return rowToRun(row);
  }

  listRunsForConversation(conversationId: string): {
    runs: OrchestrationRun[];
    plans: Plan[];
  } {
    const runRows = this.deps.db
      .prepare('SELECT * FROM runs WHERE conversation_id = ? ORDER BY created_at ASC')
      .all(conversationId) as RunRow[];
    const planRows = this.deps.db
      .prepare('SELECT plan_json FROM plans WHERE conversation_id = ? ORDER BY updated_at ASC')
      .all(conversationId) as Array<{ plan_json: string }>;

    return {
      runs: runRows.map(rowToRun),
      plans: planRows.map((p) => JSON.parse(p.plan_json) as Plan),
    };
  }

  cancelRun(runId: string): OrchestrationRun {
    const run = this.getRun(runId);
    if (run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled') {
      return run;
    }

    const controller = this.activeControllers.get(runId);
    controller?.abort(new Error('Cancelled by user'));

    const ts = nowRuntimeTimestamp(this.timezone);
    const row = this.deps.db.prepare('SELECT plan_json FROM plans WHERE run_id = ?').get(runId) as { plan_json: string } | undefined;
    if (row) {
      const plan = JSON.parse(row.plan_json) as Plan;
      if (plan.status === 'active') {
        const cancelledPlan: Plan = {
          ...plan, status: 'cancelled', updated_at: ts.utc,
          steps: plan.steps.map((step) => step.status === 'in_progress'
            ? { ...step, status: 'failed', completed_at: ts.utc, error: 'Cancelled while executing' }
            : step.status === 'pending'
              ? { ...step, status: 'not_executed', error: 'Cancelled before execution' }
              : step),
        };
        this.savePlan(runId, cancelledPlan);
        this.deps.eventStore.publish({ event_type: 'plan.updated', conversation_id: run.conversation_id, run_id: runId, task_id: plan.task_id, plan_id: plan.plan_id, payload: { plan: cancelledPlan } });
      }
    }
    this.deps.db
      .prepare(
        `UPDATE runs SET status = 'cancelled', error = 'Cancelled by user', updated_at = ?, completed_at = ?
         WHERE run_id = ? AND status IN ('queued', 'running')`,
      )
      .run(ts.utc, ts.utc, runId);

    this.deps.eventStore.publish({
      event_type: 'run.cancelled',
      conversation_id: run.conversation_id,
      run_id: runId,
      ...(run.plan_id ? { plan_id: run.plan_id } : {}),
      payload: { reason: 'Cancelled by user' },
    });

    return this.getRun(runId);
  }

  startRun(input: {
    conversationId: string;
    userRequest: string;
    workspaceId?: string | null;
    traceId: string;
  }): { run: OrchestrationRun; completion: Promise<OrchestrationRun> } {
    const { conversation } = this.deps.conversations.getWithMessages(input.conversationId);

    // Prevent duplicate concurrent runs on the same conversation
    const active = this.deps.db
      .prepare(
        `SELECT run_id FROM runs WHERE conversation_id = ? AND status IN ('queued', 'running') LIMIT 1`,
      )
      .get(input.conversationId) as { run_id: string } | undefined;
    if (active) {
      throw new RunConflictError(active.run_id);
    }

    const effectiveWorkspaceId =
      input.workspaceId !== undefined ? input.workspaceId : conversation.workspace_id;

    // Persist user message first
    this.deps.conversations.appendMessage(input.conversationId, {
      role: 'user',
      content: input.userRequest,
      metadata: { trace_id: input.traceId },
    });

    const runId = createId('run');
    const ts = nowRuntimeTimestamp(this.timezone);
    const shouldQueue = this.runningExecutions >= this.maxConcurrentExecutions;
    this.deps.db
      .prepare(
        `INSERT INTO runs (
          run_id, conversation_id, workspace_id, plan_id, status, user_request, error, state_json, created_at, updated_at, completed_at
        ) VALUES (?, ?, ?, NULL, ?, ?, NULL, '{}', ?, ?, NULL)`,
      )
      .run(
        runId,
        input.conversationId,
        effectiveWorkspaceId,
        shouldQueue ? 'queued' : 'running',
        input.userRequest,
        ts.utc,
        ts.utc,
      );

    const completion = this.scheduleExecution({
      runId,
      conversationId: input.conversationId,
      workspaceId: effectiveWorkspaceId,
      traceId: input.traceId,
      userRequest: input.userRequest,
      wasQueued: shouldQueue,
    });

    return {
      run: this.getRun(runId),
      completion,
    };
  }

  private savePlan(runId: string, plan: Plan): void {
    const ts = nowRuntimeTimestamp(this.timezone);
    this.deps.db
      .prepare(
        `INSERT INTO plans (plan_id, conversation_id, run_id, plan_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(plan_id) DO UPDATE SET plan_json = excluded.plan_json, updated_at = excluded.updated_at`,
      )
      .run(plan.plan_id, plan.conversation_id, runId, JSON.stringify(plan), ts.utc);

    this.deps.db
      .prepare('UPDATE runs SET plan_id = ?, updated_at = ? WHERE run_id = ?')
      .run(plan.plan_id, ts.utc, runId);
  }

  private async executeGraph(
    seed: {
      runId: string;
      conversationId: string;
      workspaceId: string | null;
      traceId: string;
      userRequest: string;
    },
    signal: AbortSignal,
  ): Promise<OrchestrationRun> {
    const { runId, conversationId, workspaceId, traceId, userRequest } = seed;

    const assertNotCancelled = () => {
      if (signal.aborted) {
        throw new Error('Cancelled by user');
      }
    };

    const graph = new StateGraph(OrchestrationState)
      .addNode('loadConversation', async () => {
        assertNotCancelled();
        const { conversation, messages } = this.deps.conversations.getWithMessages(conversationId);
        const ownerId = conversation.owner_id ?? 'local_user';
        const explicitWorkspaceProvided = workspaceId !== null;

        if (!explicitWorkspaceProvided) {
          const pending = findUnresolvedPendingSelection(messages);
          if (pending) {
            const chosen = matchCandidateFromUserReply(userRequest, pending.candidates);
            if (chosen && this.deps.discoveryService) {
              const resolved = this.deps.discoveryService.resolveByWorkspaceId({
                workspaceId: chosen.workspaceId,
                projectRoot: chosen.projectRoot,
                ownerId,
                traceId,
                actor: { type: 'user', id: ownerId },
              });
              const resolvedWsId = resolved.status === 'FOUND' ? resolved.workspaceId : null;
              if (resolvedWsId) {
                const ts = nowRuntimeTimestamp(this.timezone).utc;
                this.deps.db
                  .prepare('UPDATE runs SET workspace_id = ?, updated_at = ? WHERE run_id = ?')
                  .run(resolvedWsId, ts, runId);
              }
              const restoredClassification: RequestClassification = {
                schema_version: SCHEMA_VERSION,
                mode: 'mode_b_existing_project',
                confidence: 'high',
                project_name: resolved.projectName ?? pending.requested_project_name,
                analysis_scopes: pending.analysis_scopes,
                constraints: pending.constraints,
                desired_outcome: pending.desired_outcome,
                workspace_required: true,
                ready_for_phase_16_discovery: true,
                clarification_question: null,
                rationale: `Resolved pending project selection to ${chosen.workspaceId} while preserving original task and analysis scope.`,
              };
              return {
                ownerId,
                explicitWorkspaceProvided: false,
                workspaceId: resolvedWsId,
                userRequest: pending.original_user_request,
                requestClassification: restoredClassification,
                discoveryResult: resolved,
                pendingSelection: null,
                resolvedFromPendingSelection: resolved.status === 'FOUND',
              };
            }

            const replyClassification = await classifyUserRequest(
              {
                userRequest,
                hasWorkspace: false,
                ...(this.deps.router ? { router: this.deps.router } : {}),
              },
              signal,
            );
            const isCancellation = /\b(cancel|nevermind|never\s+mind|forget\s+it)\b/i.test(userRequest);
            const isDifferentProject =
              replyClassification.mode === 'mode_b_existing_project' &&
              replyClassification.project_name &&
              replyClassification.project_name.toLowerCase() !==
                (pending.requested_project_name ?? '').toLowerCase();

            if (!isCancellation && replyClassification.mode !== 'mode_a_new_project' && !isDifferentProject) {
              const repeatResult: ProjectDiscoveryResult = {
                schema_version: SCHEMA_VERSION,
                status: 'MULTIPLE_MATCHES',
                projectName: pending.requested_project_name,
                workspaceId: null,
                projectRoot: null,
                detectedLanguage: null,
                detectedFramework: null,
                projectType: null,
                matchMethod: pending.candidates[0]?.matchMethod ?? 'none',
                matchScore: pending.candidates[0]?.matchScore ?? 0,
                evidenceFiles: [],
                candidateProjects: pending.candidates,
                warnings: ['Selection was ambiguous; please choose one candidate by number or workspace ID.'],
              };
              const restoredClassification: RequestClassification = {
                schema_version: SCHEMA_VERSION,
                mode: 'mode_b_existing_project',
                confidence: 'high',
                project_name: pending.requested_project_name,
                analysis_scopes: pending.analysis_scopes,
                constraints: pending.constraints,
                desired_outcome: pending.desired_outcome,
                workspace_required: true,
                ready_for_phase_16_discovery: true,
                clarification_question: null,
                rationale: 'Awaiting candidate selection for previously matched local projects.',
              };
              return {
                ownerId,
                explicitWorkspaceProvided: false,
                workspaceId: null,
                userRequest: pending.original_user_request,
                requestClassification: restoredClassification,
                discoveryResult: repeatResult,
                pendingSelection: pending,
                resolvedFromPendingSelection: false,
              };
            }
          }
        }

        const classification = await classifyUserRequest(
          {
            userRequest,
            hasWorkspace: workspaceId !== null,
            ...(this.deps.router ? { router: this.deps.router } : {}),
          },
          signal,
        );
        return {
          ownerId,
          explicitWorkspaceProvided,
          requestClassification: classification,
          discoveryResult: null,
          pendingSelection: null,
          resolvedFromPendingSelection: false,
        };
      })
      .addNode('discoverLocalProject', async (state: GraphState) => {
        assertNotCancelled();
        if (
          state.resolvedFromPendingSelection ||
          state.discoveryResult !== null ||
          state.explicitWorkspaceProvided
        ) {
          return {};
        }

        const cls = state.requestClassification;
        // Never invoke local project discovery for Mode A or ambiguous requests
        if (!cls || cls.mode !== 'mode_b_existing_project') {
          return { discoveryResult: null, pendingSelection: null };
        }

        if (!this.deps.discoveryService) {
          return { discoveryResult: null, pendingSelection: null };
        }

        const result = this.deps.discoveryService.discover({
          projectName: cls.project_name,
          userRequest: state.userRequest,
          ownerId: state.ownerId,
          traceId: state.traceId,
          actor: { type: 'user', id: state.ownerId },
        });

        if (result.status === 'FOUND' && result.workspaceId) {
          const ts = nowRuntimeTimestamp(this.timezone).utc;
          this.deps.db
            .prepare('UPDATE runs SET workspace_id = ?, updated_at = ? WHERE run_id = ?')
            .run(result.workspaceId, ts, state.runId);
          return {
            workspaceId: result.workspaceId,
            discoveryResult: result,
            pendingSelection: null,
          };
        }

        if (result.status === 'MULTIPLE_MATCHES') {
          const pending: PendingProjectSelection = {
            original_user_request: state.userRequest,
            requested_project_name: cls.project_name,
            analysis_scopes: cls.analysis_scopes,
            constraints: cls.constraints,
            desired_outcome: cls.desired_outcome,
            candidates: result.candidateProjects,
            run_id: state.runId,
            created_at: nowRuntimeTimestamp(this.timezone).utc,
          };
          return {
            workspaceId: null,
            discoveryResult: result,
            pendingSelection: pending,
          };
        }

        return {
          workspaceId: null,
          discoveryResult: result,
          pendingSelection: null,
        };
      })
      .addNode('generatePlan', async (state: GraphState) => {
        assertNotCancelled();
        const taskId = createId('task');
        const out = await this.deps.planner.createPlan(
          {
            conversationId: state.conversationId,
            taskId,
            userRequest: state.userRequest,
            workspaceId: state.workspaceId,
            ...(state.requestClassification
              ? { classification: state.requestClassification }
              : {}),
            ...(state.discoveryResult
              ? { discoveryResult: state.discoveryResult }
              : {}),
            timezone: this.timezone,
          },
          signal,
        );
        const activePlan: Plan = {
          ...out.plan,
          status: 'active',
        };
        return {
          plan: activePlan,
          ...(out.provider_metadata ? { providerMetadata: out.provider_metadata } : {}),
        };
      })
      .addNode('validatePlan', async (state: GraphState) => {
        assertNotCancelled();
        if (!state.plan) {
          throw new Error('Planner produced no plan');
        }
        const check = this.deps.validator.validate('plan.schema.json', state.plan);
        if (!check.valid) {
          throw new Error(`Plan validation failed: ${check.errors.join('; ')}`);
        }
        this.savePlan(state.runId, state.plan);
        this.deps.eventStore.publish({
          event_type: 'plan.created',
          conversation_id: state.conversationId,
          run_id: state.runId,
          task_id: state.plan.task_id,
          plan_id: state.plan.plan_id,
          trace_id: state.traceId,
          payload: { plan: state.plan },
        });
        return {};
      })
      .addNode('executeWorkspaceTasks', async (state: GraphState) => {
        assertNotCancelled();
        const plan = state.plan!;
        const updatedSteps = [...plan.steps];
        const allFindings: string[] = [];
        const allEvidence: EvidenceEntry[] = [];
        const allRecords: AgentExecutionRecord[] = [];
        const allErrors: string[] = [];
        const allExecutionRecords: CommandExecutionResult[] = [];
        const allModelInvocations: ModelInvocationRecord[] = [];
        let researchReport: GitHubResearchReport | null = null;
        let selectedRepository: SelectedRepository | null = null;
        let lastCodingResult: CodingAgentResult | null = null;

        for (let i = 0; i < updatedSteps.length; i++) {
          assertNotCancelled();
          const step = updatedSteps[i]!;
          const evidenceStart = allEvidence.length;
          const startedAt = nowRuntimeTimestamp(this.timezone).utc;

          if (Array.isArray(step.depends_on) && step.depends_on.length > 0) {
            const blockedBy = step.depends_on.find((depId) => {
              const dep = updatedSteps.find((s) => s.step_id === depId);
              return dep && ['failed', 'blocked', 'not_executed', 'not_verified'].includes(dep.status);
            });
            if (blockedBy) {
              const reason = `Blocked by incomplete prerequisite step ${blockedBy}`;
              allErrors.push(reason);
              updatedSteps[i] = { ...step, status: 'blocked', error: reason };
              this.savePlan(state.runId, { ...plan, steps: updatedSteps, updated_at: startedAt });
              this.deps.eventStore.publish({ event_type: 'step.failed', conversation_id: state.conversationId, run_id: state.runId, task_id: plan.task_id, plan_id: plan.plan_id, trace_id: state.traceId, payload: { step_id: step.step_id, status: 'blocked', error: reason } });
              continue;
            }
          }

          if (step.agent === 'planner' && state.discoveryResult) {
            const disc = state.discoveryResult;
            const scopes = state.requestClassification?.analysis_scopes ?? [];
            const agentStartedAt = startedAt;
            this.deps.eventStore.publish({
              event_type: 'step.started',
              conversation_id: state.conversationId,
              run_id: state.runId,
              task_id: plan.task_id,
              plan_id: plan.plan_id,
              trace_id: state.traceId,
              payload: {
                step_id: step.step_id,
                index: step.index,
                title: step.title,
                agent: step.agent,
              },
            });
            this.deps.eventStore.publish({
              event_type: 'agent.started',
              conversation_id: state.conversationId,
              run_id: state.runId,
              task_id: plan.task_id,
              plan_id: plan.plan_id,
              trace_id: state.traceId,
              payload: {
                agent_id: 'local_project_discovery_service',
                step_id: step.step_id,
                task: step.title,
              },
            });

            if (disc.status === 'ACCESS_DENIED' || disc.status === 'INVALID_PATH') {
              const reason = disc.warnings[0] ?? `Local project discovery rejected (${disc.status})`;
              allErrors.push(reason);
              const failedAt = nowRuntimeTimestamp(this.timezone).utc;
              const rec: AgentExecutionRecord = {
                agent_id: 'local_project_discovery_service',
                run_id: state.runId,
                task_id: plan.task_id,
                status: 'failed',
                input_refs: [step.step_id],
                tool_calls: [{
                  tool_name: 'discoverLocalProject',
                  input: { project_name: disc.projectName },
                  output_summary: disc.status,
                  started_at: agentStartedAt,
                  completed_at: failedAt,
                  duration_ms: 1,
                  error: reason,
                }],
                evidence_refs: [],
                findings: [reason],
                started_at: agentStartedAt,
                completed_at: failedAt,
                errors: [reason],
              };
              allRecords.push(rec);
              allFindings.push(reason);
              updatedSteps[i] = {
                ...step,
                status: 'failed',
                started_at: agentStartedAt,
                completed_at: failedAt,
                error: reason,
              };
              this.savePlan(state.runId, { ...plan, steps: updatedSteps, updated_at: failedAt });
              this.deps.eventStore.publish({
                event_type: 'agent.failed',
                conversation_id: state.conversationId,
                run_id: state.runId,
                task_id: plan.task_id,
                plan_id: plan.plan_id,
                trace_id: state.traceId,
                payload: { step_id: step.step_id, record: rec, error: reason },
              });
              this.deps.eventStore.publish({
                event_type: 'step.failed',
                conversation_id: state.conversationId,
                run_id: state.runId,
                task_id: plan.task_id,
                plan_id: plan.plan_id,
                trace_id: state.traceId,
                payload: { step_id: step.step_id, error: reason },
              });
              continue;
            }

            const evId = createId('ev');
            const locator =
              disc.status === 'MULTIPLE_MATCHES'
                ? 'discovery:multiple_matches'
                : 'discovery:not_found';
            const note =
              disc.status === 'MULTIPLE_MATCHES'
                ? `Found ${disc.candidateProjects.length} candidate projects matching "${disc.projectName ?? 'request'}"`
                : `No authorized workspace matched "${disc.projectName ?? 'request'}"`;
            const evItem: EvidenceEntry = { evidence_id: evId, locator, note };
            allEvidence.push(evItem);
            this.deps.eventStore.publish({
              event_type: 'evidence.added',
              conversation_id: state.conversationId,
              run_id: state.runId,
              task_id: plan.task_id,
              plan_id: plan.plan_id,
              trace_id: state.traceId,
              payload: { ...evItem },
            });
            allFindings.push(note);
            if (scopes.length > 0) {
              allFindings.push(`Preserved analysis scopes: ${scopes.join(', ')}.`);
            }
            const completedAt = nowRuntimeTimestamp(this.timezone).utc;
            const rec: AgentExecutionRecord = {
              agent_id: 'local_project_discovery_service',
              run_id: state.runId,
              task_id: plan.task_id,
              status: 'completed',
              input_refs: [step.step_id],
              tool_calls: [{
                tool_name: 'discoverLocalProject',
                input: { project_name: disc.projectName },
                output_summary: `${disc.status} (${disc.candidateProjects.length} candidate(s))`,
                started_at: agentStartedAt,
                completed_at: completedAt,
                duration_ms: 1,
              }],
              evidence_refs: [evId],
              findings: [note],
              started_at: agentStartedAt,
              completed_at: completedAt,
              errors: [],
            };
            allRecords.push(rec);
            updatedSteps[i] = {
              ...step,
              status: 'completed',
              started_at: agentStartedAt,
              completed_at: completedAt,
              evidence_refs: [evId],
            };
            this.savePlan(state.runId, { ...plan, steps: updatedSteps, updated_at: completedAt });
            this.deps.eventStore.publish({
              event_type: 'agent.completed',
              conversation_id: state.conversationId,
              run_id: state.runId,
              task_id: plan.task_id,
              plan_id: plan.plan_id,
              trace_id: state.traceId,
              payload: { step_id: step.step_id, record: rec },
            });
            this.deps.eventStore.publish({
              event_type: 'step.completed',
              conversation_id: state.conversationId,
              run_id: state.runId,
              task_id: plan.task_id,
              plan_id: plan.plan_id,
              trace_id: state.traceId,
              payload: { step_id: step.step_id, index: step.index, discovery_status: disc.status },
            });
            continue;
          }

          if (
            step.agent === 'planner' &&
            !state.workspaceId &&
            state.requestClassification &&
            (state.requestClassification.mode === 'ambiguous' ||
              state.requestClassification.mode === 'mode_b_existing_project')
          ) {
            const cls = state.requestClassification;
            const evId = createId('ev');
            allEvidence.push({
              evidence_id: evId,
              locator: `classifier:${cls.mode}`,
              note: cls.rationale,
            });
            allFindings.push(
              cls.mode === 'ambiguous'
                ? `Clarification required: ${cls.clarification_question}`
                : `Mode B existing-project request captured: project=${cls.project_name ?? 'unspecified'}, scopes=[${cls.analysis_scopes.join(', ')}], ready_for_phase_16_discovery=${cls.ready_for_phase_16_discovery}.`,
            );
            const completedAt = nowRuntimeTimestamp(this.timezone).utc;
            updatedSteps[i] = {
              ...step,
              status: 'completed',
              started_at: startedAt,
              completed_at: completedAt,
              evidence_refs: [evId],
            };
            this.savePlan(state.runId, { ...plan, steps: updatedSteps, updated_at: completedAt });
            this.deps.eventStore.publish({
              event_type: 'step.completed',
              conversation_id: state.conversationId,
              run_id: state.runId,
              task_id: plan.task_id,
              plan_id: plan.plan_id,
              trace_id: state.traceId,
              payload: { step_id: step.step_id, index: step.index, classification: cls },
            });
            continue;
          }

          if (step.agent === 'planner' || step.agent === 'system') {
            updatedSteps[i] = { ...step, status: 'skipped', error: 'No executable operation is assigned to this step.' };
            this.savePlan(state.runId, { ...plan, steps: updatedSteps, updated_at: startedAt });
            this.deps.eventStore.publish({ event_type: 'step.progress', conversation_id: state.conversationId, run_id: state.runId, task_id: plan.task_id, plan_id: plan.plan_id, trace_id: state.traceId, payload: { step_id: step.step_id, status: 'skipped', reason: 'No executable operation is assigned to this step.' } });
            continue;
          }
          if (
            (step.agent === 'workspace' && !state.workspaceId) ||
            (step.agent === 'research' && !this.deps.researchService) ||
            (step.agent === 'execution' && !this.deps.codingAgent) ||
            !['workspace', 'research', 'execution'].includes(step.agent)
          ) {
            const reason =
              step.agent === 'workspace'
                ? 'Workspace step not executed: no workspace attached'
                : step.agent === 'research'
                  ? 'Research step not executed: research service unavailable'
                  : step.agent === 'execution'
                    ? 'Execution step not executed: coding agent unavailable'
                    : `Unsupported agent: ${step.agent}`;
            allErrors.push(reason);
            updatedSteps[i] = { ...step, status: 'not_executed', error: reason };
            this.savePlan(state.runId, { ...plan, steps: updatedSteps, updated_at: startedAt });
            this.deps.eventStore.publish({ event_type: 'step.failed', conversation_id: state.conversationId, run_id: state.runId, task_id: plan.task_id, plan_id: plan.plan_id, trace_id: state.traceId, payload: { step_id: step.step_id, status: 'not_executed', error: reason } });
            continue;
          }

          updatedSteps[i] = { ...step, status: 'in_progress', started_at: startedAt };
          const inProgPlan: Plan = { ...plan, steps: updatedSteps, updated_at: startedAt };
          this.savePlan(state.runId, inProgPlan);

          this.deps.eventStore.publish({
            event_type: 'step.started',
            conversation_id: state.conversationId,
            run_id: state.runId,
            task_id: plan.task_id,
            plan_id: plan.plan_id,
            trace_id: state.traceId,
            payload: {
              step_id: step.step_id,
              index: step.index,
              title: step.title,
              agent: step.agent,
            },
          });

          if (
            step.agent === 'workspace' &&
            state.workspaceId &&
            state.discoveryResult?.status === 'FOUND' &&
            step.title.toLowerCase().includes('discover')
          ) {
            const disc = state.discoveryResult;
            this.deps.eventStore.publish({
              event_type: 'agent.started',
              conversation_id: state.conversationId,
              run_id: state.runId,
              task_id: plan.task_id,
              plan_id: plan.plan_id,
              trace_id: state.traceId,
              payload: {
                agent_id: 'local_project_discovery_service',
                step_id: step.step_id,
                task: step.title,
              },
            });

            const evLocators = disc.evidenceFiles.length > 0
              ? disc.evidenceFiles.slice(0, 6)
              : [`workspace:${disc.workspaceId}`];
            const discEvIds: string[] = [];
            for (const loc of evLocators) {
              const evItem: EvidenceEntry = {
                evidence_id: createId('ev'),
                locator: loc,
                note: `Local project discovery identity evidence (${disc.matchMethod}, score ${disc.matchScore})`,
              };
              discEvIds.push(evItem.evidence_id);
              allEvidence.push(evItem);
              this.deps.eventStore.publish({
                event_type: 'evidence.added',
                conversation_id: state.conversationId,
                run_id: state.runId,
                task_id: plan.task_id,
                plan_id: plan.plan_id,
                trace_id: state.traceId,
                payload: { ...evItem },
              });
            }

            const scopes = state.requestClassification?.analysis_scopes ?? [];
            const discFindings = formatDiscoverySummaryLines(
              disc,
              scopes,
              state.resolvedFromPendingSelection,
            );
            allFindings.push(
              `Resolved local project "${disc.projectName}" (${disc.workspaceId}) at ${disc.projectRoot} via ${disc.matchMethod} (score ${disc.matchScore}/100); language=${disc.detectedLanguage ?? 'unknown'}, framework=${disc.detectedFramework ?? 'none'}, type=${disc.projectType ?? 'unknown'}.`,
            );
            if (scopes.length > 0) {
              allFindings.push(`Attached analysis scopes: ${scopes.join(', ')}.`);
            }
            const finishedAt = nowRuntimeTimestamp(this.timezone).utc;
            const rec: AgentExecutionRecord = {
              agent_id: 'local_project_discovery_service',
              run_id: state.runId,
              task_id: plan.task_id,
              status: 'completed',
              input_refs: [step.step_id],
              tool_calls: [{
                tool_name: 'discoverLocalProject',
                input: { project_name: state.requestClassification?.project_name ?? disc.projectName },
                output_summary: `FOUND ${disc.workspaceId} (${disc.matchMethod})`,
                started_at: startedAt,
                completed_at: finishedAt,
                duration_ms: 1,
              }],
              evidence_refs: discEvIds,
              findings: discFindings,
              started_at: startedAt,
              completed_at: finishedAt,
              errors: [],
            };
            allRecords.push(rec);
            this.deps.eventStore.publish({
              event_type: 'agent.completed',
              conversation_id: state.conversationId,
              run_id: state.runId,
              task_id: plan.task_id,
              plan_id: plan.plan_id,
              trace_id: state.traceId,
              payload: { step_id: step.step_id, record: rec },
            });
          } else if (step.agent === 'workspace' && state.workspaceId) {
            this.deps.eventStore.publish({
              event_type: 'agent.started',
              conversation_id: state.conversationId,
              run_id: state.runId,
              task_id: plan.task_id,
              plan_id: plan.plan_id,
              trace_id: state.traceId,
              payload: {
                agent_id: this.deps.workspaceAgent.id,
                step_id: step.step_id,
                task: step.title,
              },
            });

            const res = await this.deps.workspaceAgent.executeStep({
              workspaceId: state.workspaceId,
              runId: state.runId,
              taskId: plan.task_id,
              traceId: state.traceId,
              stepTitle: step.title,
              userRequest: state.userRequest,
              signal,
            });
            assertNotCancelled();

            res.record.input_refs.push(step.step_id);
            allRecords.push(res.record);
            allFindings.push(...res.findings);
            allEvidence.push(...res.evidenceItems);

            for (const ev of res.evidenceItems) {
              this.deps.eventStore.publish({
                event_type: 'evidence.added',
                conversation_id: state.conversationId,
                run_id: state.runId,
                task_id: plan.task_id,
                plan_id: plan.plan_id,
                trace_id: state.traceId,
                payload: ev,
              });
            }

            if (res.record.status === 'failed') {
              const errMsg = res.record.errors.join('; ') || 'Workspace agent failed';
              allErrors.push(errMsg);
              const failedAt = nowRuntimeTimestamp(this.timezone).utc;
              updatedSteps[i] = {
                ...updatedSteps[i]!,
                status: 'failed',
                completed_at: failedAt,
                error: errMsg,
              };
              this.deps.eventStore.publish({
                event_type: 'agent.failed',
                conversation_id: state.conversationId,
                run_id: state.runId,
                task_id: plan.task_id,
                plan_id: plan.plan_id,
                trace_id: state.traceId,
                payload: { record: res.record, error: errMsg },
              });
              this.deps.eventStore.publish({
                event_type: 'step.failed',
                conversation_id: state.conversationId,
                run_id: state.runId,
                task_id: plan.task_id,
                plan_id: plan.plan_id,
                trace_id: state.traceId,
                payload: { step_id: step.step_id, error: errMsg },
              });
              this.savePlan(state.runId, { ...plan, steps: updatedSteps, updated_at: failedAt });
              continue;
            }

            this.deps.eventStore.publish({
              event_type: 'agent.completed',
              conversation_id: state.conversationId,
              run_id: state.runId,
              task_id: plan.task_id,
              plan_id: plan.plan_id,
              trace_id: state.traceId,
              payload: { record: res.record },
            });
          } else if (step.agent === 'research' && this.deps.researchService) {
            this.deps.eventStore.publish({
              event_type: 'agent.started',
              conversation_id: state.conversationId,
              run_id: state.runId,
              task_id: plan.task_id,
              plan_id: plan.plan_id,
              trace_id: state.traceId,
              payload: {
                agent_id: 'github_research_engine',
                step_id: step.step_id,
                task: step.title,
              },
            });

            const workspaceStack =
              state.workspaceId && this.deps.indexer
                ? this.deps.indexer.getPersistedIndex(state.workspaceId)?.stack ?? []
                : [];
            const researchStarted = Date.now();
            try {
            researchReport = await this.deps.researchService.executeResearch({
              query: state.userRequest,
              ...(workspaceStack.length > 0 ? { workspaceStack } : {}),
              conversationId: state.conversationId,
              runId: state.runId,
              traceId: state.traceId,
            });
            assertNotCancelled();

            const researchFailed = researchReport.discovered_count === 0 || researchReport.inspected_count === 0;
            const researchError = researchFailed ? (researchReport.incomplete_reason || 'GitHub research produced no inspected repositories') : '';
            const researchFinished = nowRuntimeTimestamp(this.timezone).utc;
            const record: AgentExecutionRecord = {
              agent_id: 'github_research_engine', run_id: state.runId, task_id: plan.task_id,
              status: researchFailed ? 'failed' : 'completed', input_refs: [step.step_id],
              tool_calls: [{ tool_name: 'executeResearch', input: { query: state.userRequest }, output_summary: JSON.stringify({ report_id: researchReport.report_id, queries: researchReport.queries_executed, discovered: researchReport.discovered_count, inspected: researchReport.inspected_count }), started_at: startedAt, completed_at: researchFinished, duration_ms: Date.now() - researchStarted, ...(researchFailed ? { error: researchError } : {}) }],
              evidence_refs: researchReport.evidence.map((ev) => ev.evidence_id), findings: [`Research report ${researchReport.report_id}`], started_at: startedAt, completed_at: researchFinished, errors: researchFailed ? [researchError] : [],
            };
            allRecords.push(record);
            this.deps.eventStore.publish({ event_type: researchFailed ? 'agent.failed' : 'agent.completed', conversation_id: state.conversationId, run_id: state.runId, task_id: plan.task_id, plan_id: plan.plan_id, trace_id: state.traceId, payload: { step_id: step.step_id, record } });

            allFindings.push(
              `GitHub research discovered ${researchReport.discovered_count} repositories, inspected ${researchReport.inspected_count}, incomplete=${researchReport.incomplete_results}.`,
            );
            for (const rec of researchReport.recommendations) {
              const compat = researchReport.compatibility.find(
                (c) => c.repository === rec.repository,
              );
              const compatSummary = compat
                ? ` Compatibility: ${compat.overall_status} (language=${compat.dimensions.language}, runtime=${compat.dimensions.runtime}, dependency=${compat.dimensions.dependency}, architecture=${compat.dimensions.architecture}, complexity=${compat.dimensions.integration_complexity}).`
                : '';
              allFindings.push(`${rec.repository}: ${rec.rationale}${compatSummary}`);
            }
            for (const ev of researchReport.evidence.slice(0, 8)) {
              allEvidence.push({
                evidence_id: ev.evidence_id,
                locator: ev.file_path ? `${ev.repository}/${ev.file_path}` : ev.repository,
                note: ev.claim,
              });
            }

            if (
              researchReport.discovered_count === 0 ||
              researchReport.inspected_count === 0
            ) {
              const reason =
                researchReport.incomplete_reason ||
                `GitHub research discovered ${researchReport.discovered_count} repositories and inspected ${researchReport.inspected_count}`;
              allErrors.push(reason);
              const failedAt = nowRuntimeTimestamp(this.timezone).utc;
              updatedSteps[i] = {
                ...updatedSteps[i]!,
                status: 'failed',
                completed_at: failedAt,
                error: reason,
              };
              const stepFailedPlan: Plan = {
                ...plan,
                steps: updatedSteps,
                updated_at: failedAt,
              };
              this.savePlan(state.runId, stepFailedPlan);
              this.deps.eventStore.publish({
                event_type: 'step.failed',
                conversation_id: state.conversationId,
                run_id: state.runId,
                task_id: plan.task_id,
                plan_id: plan.plan_id,
                trace_id: state.traceId,
                payload: { step_id: step.step_id, index: step.index, error: reason },
              });
              continue;
            }
            selectedRepository = this.deps.researchService.getSelectedRepository(researchReport.report_id);
            const researchModelInv = this.deps.researchService.getModelInvocation?.(
              researchReport.report_id,
            );
            if (researchModelInv) {
              allModelInvocations.push(researchModelInv);
            }
            if (selectedRepository) {
              allFindings.push(
                `Selected repository for execution: ${selectedRepository.full_name} (${selectedRepository.clone_url}, suitability=${selectedRepository.suitability_status}, score=${selectedRepository.score}/100).`,
              );
            }
            } catch (err) {
              if (signal.aborted) throw err;
              const reason = err instanceof Error ? err.message : 'Research agent failed';
              allErrors.push(reason);
              const failedAt = nowRuntimeTimestamp(this.timezone).utc;
              const record: AgentExecutionRecord = { agent_id: 'github_research_engine', run_id: state.runId, task_id: plan.task_id, status: 'failed', input_refs: [step.step_id], tool_calls: [{ tool_name: 'executeResearch', input: { query: state.userRequest }, output_summary: 'error', started_at: startedAt, completed_at: failedAt, duration_ms: Date.now() - researchStarted, error: reason }], evidence_refs: [], findings: [], started_at: startedAt, completed_at: failedAt, errors: [reason] };
              allRecords.push(record);
              updatedSteps[i] = { ...updatedSteps[i]!, status: 'failed', completed_at: failedAt, error: reason };
              this.savePlan(state.runId, { ...plan, steps: updatedSteps, updated_at: failedAt });
              this.deps.eventStore.publish({ event_type: 'agent.failed', conversation_id: state.conversationId, run_id: state.runId, task_id: plan.task_id, plan_id: plan.plan_id, trace_id: state.traceId, payload: { step_id: step.step_id, record, error: reason } });
              this.deps.eventStore.publish({ event_type: 'step.failed', conversation_id: state.conversationId, run_id: state.runId, task_id: plan.task_id, plan_id: plan.plan_id, trace_id: state.traceId, payload: { step_id: step.step_id, error: reason } });
              continue;
            }
          } else if (step.agent === 'execution' && this.deps.codingAgent) {
            if (!selectedRepository) {
              const reason = 'Execution step blocked: no verified repository selected by ResearchAgent';
              allErrors.push(reason);
              const blockedAt = nowRuntimeTimestamp(this.timezone).utc;
              updatedSteps[i] = { ...updatedSteps[i]!, status: 'blocked', error: reason };
              this.savePlan(state.runId, { ...plan, steps: updatedSteps, updated_at: blockedAt });
              this.deps.eventStore.publish({
                event_type: 'step.failed',
                conversation_id: state.conversationId,
                run_id: state.runId,
                task_id: plan.task_id,
                plan_id: plan.plan_id,
                trace_id: state.traceId,
                payload: { step_id: step.step_id, status: 'blocked', error: reason },
              });
              continue;
            }

            this.deps.eventStore.publish({
              event_type: 'agent.started',
              conversation_id: state.conversationId,
              run_id: state.runId,
              task_id: plan.task_id,
              plan_id: plan.plan_id,
              trace_id: state.traceId,
              payload: {
                agent_id: this.deps.codingAgent.id,
                step_id: step.step_id,
                task: step.title,
                selected_repository: selectedRepository.full_name,
              },
            });

            const codingRes = await this.deps.codingAgent.executeAutonomousRepoTask({
              selectedRepo: selectedRepository,
              userRequest: state.userRequest,
              runId: state.runId,
              taskId: plan.task_id,
              stepId: step.step_id,
              signal,
            });
            assertNotCancelled();

            allRecords.push(codingRes.record);
            allExecutionRecords.push(...codingRes.commands);
            allFindings.push(...codingRes.findings);
            allEvidence.push(...codingRes.evidenceItems);
            lastCodingResult = codingRes;
            if (Array.isArray(codingRes.model_invocations)) {
              allModelInvocations.push(...codingRes.model_invocations);
            }

            for (const ev of codingRes.evidenceItems) {
              this.deps.eventStore.publish({
                event_type: 'evidence.added',
                conversation_id: state.conversationId,
                run_id: state.runId,
                task_id: plan.task_id,
                plan_id: plan.plan_id,
                trace_id: state.traceId,
                payload: ev,
              });
            }

            const codingValidation = validateCodingTaskCompletion(codingRes, {
              suitabilityVerified: selectedRepository.suitability_status === 'suitable',
              requireCliVerification: isCliTaskRequest(state.userRequest),
            });

            if (codingRes.record.status !== 'completed' || codingValidation.status !== 'COMPLETED') {
              const reason =
                [
                  ...codingRes.record.errors,
                  ...(codingValidation.status !== 'COMPLETED' ? codingValidation.reasons : []),
                ]
                  .filter(Boolean)
                  .join('; ') || 'Autonomous coding execution failed';
              allErrors.push(reason);
              const failedAt = nowRuntimeTimestamp(this.timezone).utc;
              updatedSteps[i] = { ...updatedSteps[i]!, status: 'failed', completed_at: failedAt, error: reason };
              this.savePlan(state.runId, { ...plan, steps: updatedSteps, updated_at: failedAt });
              this.deps.eventStore.publish({
                event_type: 'agent.failed',
                conversation_id: state.conversationId,
                run_id: state.runId,
                task_id: plan.task_id,
                plan_id: plan.plan_id,
                trace_id: state.traceId,
                payload: { step_id: step.step_id, record: codingRes.record, error: reason },
              });
              this.deps.eventStore.publish({
                event_type: 'step.failed',
                conversation_id: state.conversationId,
                run_id: state.runId,
                task_id: plan.task_id,
                plan_id: plan.plan_id,
                trace_id: state.traceId,
                payload: { step_id: step.step_id, error: reason },
              });
              continue;
            }

            this.deps.eventStore.publish({
              event_type: 'agent.completed',
              conversation_id: state.conversationId,
              run_id: state.runId,
              task_id: plan.task_id,
              plan_id: plan.plan_id,
              trace_id: state.traceId,
              payload: { step_id: step.step_id, record: codingRes.record },
            });
          }

          const completedAt = nowRuntimeTimestamp(this.timezone).utc;
          const stepEvidence = allEvidence.slice(evidenceStart).map((e) => e.evidence_id);
          if (stepEvidence.length === 0) {
            const reason = 'Step produced no verifiable evidence';
            allErrors.push(reason);
            updatedSteps[i] = {
              ...updatedSteps[i]!,
              status: 'not_verified',
              completed_at: completedAt,
              error: reason,
            };
            this.savePlan(state.runId, { ...plan, steps: updatedSteps, updated_at: completedAt });
            this.deps.eventStore.publish({
              event_type: 'step.failed',
              conversation_id: state.conversationId,
              run_id: state.runId,
              task_id: plan.task_id,
              plan_id: plan.plan_id,
              trace_id: state.traceId,
              payload: { step_id: step.step_id, status: 'not_verified', error: reason },
            });
            continue;
          }
          updatedSteps[i] = {
            ...updatedSteps[i]!,
            status: 'completed',
            completed_at: completedAt,
            evidence_refs: stepEvidence,
          };
          const stepDonePlan: Plan = {
            ...plan,
            steps: updatedSteps,
            updated_at: completedAt,
          };
          this.savePlan(state.runId, stepDonePlan);

          this.deps.eventStore.publish({
            event_type: 'step.completed',
            conversation_id: state.conversationId,
            run_id: state.runId,
            task_id: plan.task_id,
            plan_id: plan.plan_id,
            trace_id: state.traceId,
            payload: { step_id: step.step_id, index: step.index },
          });
        }

        const completionValidation = validatePlanCompletion({
          ...plan,
          steps: updatedSteps,
        });
        if (!completionValidation.valid) {
          allErrors.push(...completionValidation.reasons);
        }
        const completedPlan: Plan = {
          ...plan,
          status: completionValidation.finalPlanStatus,
          steps: updatedSteps,
          updated_at: nowRuntimeTimestamp(this.timezone).utc,
        };
        this.savePlan(state.runId, completedPlan);
        this.deps.eventStore.publish({
          event_type: 'plan.updated',
          conversation_id: state.conversationId,
          run_id: state.runId,
          task_id: plan.task_id,
          plan_id: plan.plan_id,
          trace_id: state.traceId,
          payload: { plan: completedPlan },
        });

        return {
          plan: completedPlan,
          findings: allFindings,
          evidenceItems: allEvidence,
          agentRecords: allRecords,
          researchReport,
          selectedRepository,
          executionRecords: allExecutionRecords,
          executionErrors: allErrors,
          modelInvocations: allModelInvocations,
          codingSummary: lastCodingResult
            ? (() => {
                const baselineStage = lastCodingResult.stages.find((s) => s.stage === 'baseline_test');
                const finalTestStage = [...lastCodingResult.stages]
                  .reverse()
                  .find((s) => s.stage === 'test');
                const regressionStage = [...lastCodingResult.stages]
                  .reverse()
                  .find((s) => s.stage === 'regression_test');
                const qualityStage = [...lastCodingResult.stages]
                  .reverse()
                  .find((s) => s.stage === 'quality');
                const cliStage = lastCodingResult.stages.find((s) => s.stage === 'cli_verify');
                const llmInv = lastCodingResult.model_invocations[0];
                const completionDecision = validateCodingTaskCompletion(lastCodingResult, {
                  suitabilityVerified: selectedRepository?.suitability_status === 'suitable',
                  requireCliVerification: isCliTaskRequest(state.userRequest),
                });
                return {
                  repository: selectedRepository?.full_name ?? 'unknown',
                  coding_mode: lastCodingResult.model_invocations.length > 0 ? 'llm' : 'none',
                  llm_provider: llmInv?.provider ?? 'opencode_cli',
                  llm_model: llmInv?.model ?? 'opencode/big-pickle',
                  llm_generation_status: llmInv?.status ?? 'not_invoked',
                  files_inspected: lastCodingResult.files_inspected,
                  modified_files: lastCodingResult.modified_upstream_files,
                  generated_patch: lastCodingResult.generated_patch_diff,
                  diff_summary: lastCodingResult.generated_patch_diff,
                  generated_patch_history: lastCodingResult.generated_patch_history ?? [],
                  repair_attempts: lastCodingResult.repair_attempts.map((r) => ({
                    attempt: r.attempt,
                    failure_stage: 'test',
                    error_summary: r.error_summary ?? '',
                    patch_applied: true,
                    succeeded: r.status === 'completed',
                  })),
                  baseline_test_result: baselineStage
                    ? {
                        exit_code: baselineStage.exit_code ?? null,
                        summary: baselineStage.evidence ?? baselineStage.error ?? baselineStage.status,
                      }
                    : undefined,
                  final_test_result: finalTestStage
                    ? {
                        exit_code: finalTestStage.exit_code ?? null,
                        summary: finalTestStage.evidence ?? finalTestStage.error ?? finalTestStage.status,
                      }
                    : undefined,
                  regression_test_result: regressionStage
                    ? {
                        exit_code: regressionStage.exit_code ?? null,
                        summary: regressionStage.evidence ?? regressionStage.error ?? regressionStage.status,
                      }
                    : undefined,
                  quality_result: qualityStage
                    ? {
                        exit_code: qualityStage.exit_code ?? null,
                        summary: qualityStage.evidence ?? qualityStage.error ?? qualityStage.status,
                      }
                    : undefined,
                  cli_verification: cliStage
                    ? {
                        executed: cliStage.status === 'COMPLETED' || cliStage.status === 'FAILED',
                        exit_code: cliStage.exit_code ?? null,
                        output: cliStage.evidence ?? cliStage.error ?? '',
                      }
                    : undefined,
                  cleanup_verified: lastCodingResult.cleanup_verified,
                  workspace_integrity: lastCodingResult.workspace_integrity_verified,
                  completion_decision: completionDecision.status,
                  completion_reasons: completionDecision.reasons,
                  stages: lastCodingResult.stages,
                };
              })()
            : null,
        };
      })
      .addNode('validateResults', async (state: GraphState) => {
        assertNotCancelled();
        if (state.plan?.status === 'completed' && state.workspaceId && state.findings.length === 0 && !state.researchReport) {
          throw new Error('Workspace execution produced zero findings');
        }
        return {};
      })
      .addNode('generateFinalResponse', async (state: GraphState) => {
        assertNotCancelled();
        let responseText = '';
        let providerMeta = state.providerMetadata;
        let generatedDiagram: Diagram | null = null;

        // Generate a canonical diagram when relevant to the request & evidence
        const lowerReq = state.userRequest.toLowerCase();
        const wantsDiagram =
          lowerReq.includes('diagram') ||
          lowerReq.includes('architecture') ||
          lowerReq.includes('communicate') ||
          lowerReq.includes('visual') ||
          lowerReq.includes('graph');

        if (wantsDiagram && this.deps.diagramService) {
          try {
            if (state.researchReport && state.researchReport.repositories.length > 0) {
              generatedDiagram = await generateResearchDiagram({
                report: state.researchReport,
                conversationId: state.conversationId,
                timezone: this.timezone,
              });
            } else if (state.workspaceId && this.deps.workspaces && this.deps.indexer) {
              const ws = this.deps.workspaces.getById(state.workspaceId);
              const idx = this.deps.indexer.getPersistedIndex(ws.id);
              if (idx) {
                if (lowerReq.includes('depend') && !lowerReq.includes('architect')) {
                  generatedDiagram = await generateDependencyDiagram({
                    workspaceId: ws.id,
                    workspaceName: ws.name,
                    treeHash: ws.tree_hash,
                    index: idx,
                    conversationId: state.conversationId,
                    timezone: this.timezone,
                  });
                } else {
                  generatedDiagram = await generateWorkspaceArchitectureDiagram({
                    workspaceId: ws.id,
                    workspaceName: ws.name,
                    treeHash: ws.tree_hash,
                    index: idx,
                    conversationId: state.conversationId,
                    timezone: this.timezone,
                  });
                }
              }
            }
            if (generatedDiagram) {
              this.deps.diagramService.saveDiagram(generatedDiagram);
            }
          } catch {
            generatedDiagram = null;
          }
        }

        // Use LLM Router if enabled providers exist, grounded strictly in collected findings
        // Deterministic shortcuts for ambiguous clarification & non-FOUND discovery outcomes
        if (state.requestClassification?.mode === 'ambiguous') {
          responseText =
            state.requestClassification.clarification_question ??
            'Are you planning a new application from scratch, or analyzing an existing local project?';
          this.deps.eventStore.publish({
            event_type: 'message.delta',
            conversation_id: state.conversationId,
            run_id: state.runId,
            ...(state.plan ? { plan_id: state.plan.plan_id } : {}),
            trace_id: state.traceId,
            payload: { delta: responseText },
          });
        } else if (state.discoveryResult && state.discoveryResult.status === 'MULTIPLE_MATCHES') {
          responseText = formatMultipleMatchesMessage(state.discoveryResult, state.pendingSelection);
          this.deps.eventStore.publish({
            event_type: 'message.delta',
            conversation_id: state.conversationId,
            run_id: state.runId,
            ...(state.plan ? { plan_id: state.plan.plan_id } : {}),
            trace_id: state.traceId,
            payload: { delta: responseText },
          });
        } else if (state.discoveryResult && state.discoveryResult.status === 'NOT_FOUND') {
          responseText = formatNotFoundMessage(
            state.discoveryResult,
            state.requestClassification?.analysis_scopes ?? [],
          );
          this.deps.eventStore.publish({
            event_type: 'message.delta',
            conversation_id: state.conversationId,
            run_id: state.runId,
            ...(state.plan ? { plan_id: state.plan.plan_id } : {}),
            trace_id: state.traceId,
            payload: { delta: responseText },
          });
        } else if (
          state.discoveryResult &&
          (state.discoveryResult.status === 'ACCESS_DENIED' ||
            state.discoveryResult.status === 'INVALID_PATH')
        ) {
          responseText = formatRejectedDiscoveryMessage(state.discoveryResult);
          this.deps.eventStore.publish({
            event_type: 'message.delta',
            conversation_id: state.conversationId,
            run_id: state.runId,
            ...(state.plan ? { plan_id: state.plan.plan_id } : {}),
            trace_id: state.traceId,
            payload: { delta: responseText },
          });
        } else if (this.deps.router && this.deps.router.listProviders().length > 0) {
          try {
            const evidenceSummary = state.evidenceItems
              .map((e) => `- [${e.evidence_id}] ${e.locator}: ${e.note}`)
              .join('\n');
            const llmReq: LLMRequest = {
              schema_version: SCHEMA_VERSION,
              messages: [
                {
                  role: 'system',
                  content:
                    'You are Chronix. Summarize ONLY the verified findings and file references below. Never invent files, dependencies, or services.',
                },
                {
                  role: 'user',
                  content: `Request: ${state.userRequest}\n\nVerified Findings:\n${state.findings.join('\n')}\n\nEvidence:\n${evidenceSummary}`,
                },
              ],
              temperature: 0.2,
              max_tokens: 900,
              trace_id: state.traceId,
            };

            for await (const chunk of this.deps.router.stream(llmReq, signal)) {
              if (chunk.delta) {
                responseText += chunk.delta;
                this.deps.eventStore.publish({
                  event_type: 'message.delta',
                  conversation_id: state.conversationId,
                  run_id: state.runId,
                  ...(state.plan ? { plan_id: state.plan.plan_id } : {}),
                  trace_id: state.traceId,
                  payload: { delta: chunk.delta },
                });
              }
              providerMeta = {
                provider_id: chunk.provider_id,
                model: chunk.model,
              };
            }
          } catch {
            if (!responseText) {
              responseText = '';
            }
          }
        }

        // Evidence-only deterministic synthesis fallback (ADR-013)
        if (!responseText.trim()) {
          const lines: string[] = [];
          if (state.discoveryResult?.status === 'FOUND') {
            lines.push(
              ...formatDiscoverySummaryLines(
                state.discoveryResult,
                state.requestClassification?.analysis_scopes ?? [],
                state.resolvedFromPendingSelection,
              ),
            );
            lines.push('');
          }
          if (state.findings.length > 0) {
            lines.push('**Verified Findings**');
            for (const f of state.findings) {
              lines.push(`- ${f}`);
            }
          } else if (state.requestClassification?.mode === 'mode_a_new_project') {
            const cls = state.requestClassification;
            lines.push('**Mode A — New Project Planning**');
            lines.push(`- Desired outcome: ${cls.desired_outcome ?? state.userRequest}`);
            lines.push(`- Planning scopes: ${cls.analysis_scopes.join(', ')}`);
            if (cls.constraints.length > 0) {
              lines.push(`- Constraints: ${cls.constraints.join(', ')}`);
            }
          } else if (state.requestClassification?.mode === 'mode_b_existing_project') {
            const cls = state.requestClassification;
            lines.push('**Mode B — Existing Project Analysis (Phase 15 Classification)**');
            lines.push(`- Target project: ${cls.project_name ?? 'unspecified'}`);
            lines.push(`- Requested scopes: ${cls.analysis_scopes.join(', ')}`);
            lines.push('- Status: Prepared for Phase 16 local project discovery (no workspace files modified).');
          } else {
            lines.push(
              'No workspace is currently attached. Authorize a workspace folder to inspect project architecture, dependencies, and source files.',
            );
          }
          if (state.evidenceItems.length > 0) {
            lines.push('');
            lines.push('**Evidence References**');
            for (const ev of state.evidenceItems) {
              lines.push(`- \`${ev.locator}\` (${ev.note})`);
            }
          }
          responseText = lines.join('\n');

          this.deps.eventStore.publish({
            event_type: 'message.delta',
            conversation_id: state.conversationId,
            run_id: state.runId,
            ...(state.plan ? { plan_id: state.plan.plan_id } : {}),
            trace_id: state.traceId,
            payload: { delta: responseText },
          });
        }

        this.deps.eventStore.publish({
          event_type: 'message.completed',
          conversation_id: state.conversationId,
          run_id: state.runId,
          ...(state.plan ? { plan_id: state.plan.plan_id } : {}),
          trace_id: state.traceId,
          payload: {
            content: responseText,
            evidence_refs: state.evidenceItems,
            research_report: state.researchReport,
            diagram: generatedDiagram,
            provider_metadata: providerMeta,
            ...(state.discoveryResult ? { project_discovery: state.discoveryResult } : {}),
          },
        });

        return {
          finalResponse: responseText,
          diagram: generatedDiagram,
          providerMetadata: providerMeta,
        };
      })
      .addNode('persistConversation', async (state: GraphState) => {
        assertNotCancelled();
        const msg = this.deps.conversations.appendMessage(state.conversationId, {
          role: 'assistant',
          content: state.finalResponse,
          metadata: {
            run_id: state.runId,
            plan_id: state.plan?.plan_id ?? null,
            evidence_refs: state.evidenceItems,
            agent_records: state.agentRecords,
            research_report: state.researchReport,
            selected_repository: state.selectedRepository,
            execution_records: state.executionRecords,
            coding_summary: state.codingSummary,
            model_invocations: state.modelInvocations ?? [],
            diagram_id: state.diagram?.diagram_id ?? null,
            diagram: state.diagram,
            provider_metadata: state.providerMetadata,
            request_classification: state.requestClassification,
            project_discovery: state.discoveryResult,
            pending_discovery_selection: state.pendingSelection,
            discovery_selection_resolved: state.resolvedFromPendingSelection,
            resolved_workspace_id: state.workspaceId,
          },
        });
        return {
          providerMetadata: {
            ...(state.providerMetadata ?? {}),
            message_id: msg.id,
          },
        };
      })
      .addEdge(START, 'loadConversation')
      .addEdge('loadConversation', 'discoverLocalProject')
      .addEdge('discoverLocalProject', 'generatePlan')
      .addEdge('generatePlan', 'validatePlan')
      .addEdge('validatePlan', 'executeWorkspaceTasks')
      .addEdge('executeWorkspaceTasks', 'validateResults')
      .addEdge('validateResults', 'generateFinalResponse')
      .addEdge('generateFinalResponse', 'persistConversation')
      .addEdge('persistConversation', END);

    const compiled = graph.compile({ checkpointer: this.checkpointer });

    try {
      const finalState = await compiled.invoke(
        {
          runId,
          conversationId,
          workspaceId,
          explicitWorkspaceProvided: workspaceId !== null,
          ownerId: 'local_user',
          traceId,
          userRequest,
          requestClassification: null,
          discoveryResult: null,
          pendingSelection: null,
          resolvedFromPendingSelection: false,
          plan: null,
          findings: [],
          evidenceItems: [],
          agentRecords: [],
          researchReport: null,
          diagram: null,
          providerMetadata: null,
          finalResponse: '',
          executionErrors: [],
        },
        {
          configurable: {
            thread_id: conversationId,
          },
        },
      );

      if (signal.aborted) {
        return this.getRun(runId);
      }

      const ts = nowRuntimeTimestamp(this.timezone);
      const summaryState = {
        evidence_count: finalState.evidenceItems.length,
        agent_records: finalState.agentRecords,
        provider_metadata: finalState.providerMetadata,
        request_classification: finalState.requestClassification,
        project_discovery: finalState.discoveryResult,
        pending_discovery_selection: finalState.pendingSelection,
        resolved_workspace_id: finalState.workspaceId,
      };

      const runFailed = finalState.plan?.status !== 'completed';
      const runError = finalState.executionErrors.join('; ') || 'Plan did not execute any actionable step';
      this.deps.db
        .prepare(
          `UPDATE runs SET status = ?, error = ?, state_json = ?, updated_at = ?, completed_at = ?
           WHERE run_id = ? AND status = 'running'`,
        )
        .run(runFailed ? 'failed' : 'completed', runFailed ? runError : null, JSON.stringify(summaryState), ts.utc, ts.utc, runId);

      this.deps.eventStore.publish({
        event_type: runFailed ? 'run.failed' : 'run.completed',
        conversation_id: conversationId,
        run_id: runId,
        ...(finalState.plan ? { plan_id: finalState.plan.plan_id } : {}),
        trace_id: traceId,
        payload: {
          status: runFailed ? 'failed' : 'completed',
          ...(runFailed ? { error: runError } : {}),
          evidence_count: finalState.evidenceItems.length,
        },
      });

      return this.getRun(runId);
    } catch (err) {
      if (signal.aborted) {
        return this.getRun(runId);
      }
      const message = err instanceof Error ? err.message : 'Orchestration failed';
      const ts = nowRuntimeTimestamp(this.timezone);
      const savedPlan = this.deps.db.prepare('SELECT plan_json FROM plans WHERE run_id = ?').get(runId) as { plan_json: string } | undefined;
      if (savedPlan) {
        const plan = JSON.parse(savedPlan.plan_json) as Plan;
        if (plan.status === 'active') {
          const failedPlan: Plan = {
            ...plan,
            status: 'failed',
            updated_at: ts.utc,
            steps: plan.steps.map((step) => step.status === 'in_progress'
              ? { ...step, status: 'failed', completed_at: ts.utc, error: message }
              : step.status === 'pending'
                ? { ...step, status: 'not_executed', error: 'Run failed before this step executed' }
                : step),
          };
          this.savePlan(runId, failedPlan);
          this.deps.eventStore.publish({ event_type: 'plan.updated', conversation_id: conversationId, run_id: runId, task_id: plan.task_id, plan_id: plan.plan_id, trace_id: traceId, payload: { plan: failedPlan } });
        }
      }
      this.deps.db
        .prepare(
          `UPDATE runs SET status = 'failed', error = ?, updated_at = ?, completed_at = ?
           WHERE run_id = ? AND status IN ('queued', 'running')`,
        )
        .run(message, ts.utc, ts.utc, runId);

      this.deps.eventStore.publish({
        event_type: 'run.failed',
        conversation_id: conversationId,
        run_id: runId,
        trace_id: traceId,
        payload: { error: message },
      });

      return this.getRun(runId);
    }
  }
}
