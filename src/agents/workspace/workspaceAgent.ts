import type { AuditLogger } from '../../audit/auditLogger.js';
import type { LexicalSearchHit } from '../../intelligence/lexicalIndex.js';
import type { WorkspaceIndex } from '../../types/contracts.js';
import { createId } from '../../utils/runtime.js';
import {
  type AgentExecutionRecord,
  type ToolCallRecord,
  runAgentTool,
} from '../mastraAdapter.js';
import {
  createWorkspaceTools,
  type WorkspaceToolDeps,
} from './workspaceTools.js';

export interface WorkspaceStepInput {
  workspaceId: string;
  runId: string;
  taskId: string;
  traceId: string;
  stepTitle: string;
  userRequest: string;
  signal?: AbortSignal;
}

export interface WorkspaceAgentResult {
  record: AgentExecutionRecord;
  findings: string[];
  evidenceItems: Array<{
    evidence_id: string;
    locator: string;
    note: string;
  }>;
}

export class WorkspaceAgent {
  readonly id = 'mastra_workspace_agent';
  private readonly tools: ReturnType<typeof createWorkspaceTools>;
  private readonly audit: AuditLogger;

  constructor(deps: WorkspaceToolDeps, audit: AuditLogger) {
    this.tools = createWorkspaceTools(deps);
    this.audit = audit;
  }

  async executeStep(input: WorkspaceStepInput): Promise<WorkspaceAgentResult> {
    const startedAt = new Date().toISOString();
    const toolCalls: ToolCallRecord[] = [];
    const findings: string[] = [];
    const evidenceItems: WorkspaceAgentResult['evidenceItems'] = [];
    const errors: string[] = [];

    const toolCtx = {
      workspaceId: input.workspaceId,
      runId: input.runId,
      traceId: input.traceId,
      ...(input.signal ? { signal: input.signal } : {}),
      onToolCall: (rec: ToolCallRecord) => {
        toolCalls.push(rec);
        this.audit.append({
          trace_id: input.traceId,
          actor: { type: 'agent', id: this.id },
          action: 'fs.list',
          target: `${input.workspaceId}:${rec.tool_name}`,
          outcome: rec.error ? 'error' : 'allowed',
          details: {
            run_id: input.runId,
            task_id: input.taskId,
            duration_ms: rec.duration_ms,
            ...(rec.error ? { error: rec.error } : {}),
          },
        });
      },
    };

    try {
      const lowerTitle = input.stepTitle.toLowerCase();

      if (lowerTitle.includes('depend') || lowerTitle.includes('auth') || lowerTitle.includes('session')) {
        const files = await runAgentTool(this.tools.listWorkspaceFiles, { workspace_id: input.workspaceId }, toolCtx);
        const manifests = ['package.json', 'apps/dashboard/package.json'];
        for (const file of manifests) {
          if (!files.includes(file)) {
            findings.push(`Manifest not found in discovered workspace files: ${file}.`);
            continue;
          }
          const result = await runAgentTool(this.tools.getFileEvidence, { workspace_id: input.workspaceId, file_path: file, end_line: 100000 }, toolCtx) as { excerpt: string };
          try {
            const manifest = JSON.parse(result.excerpt) as Record<string, unknown>;
            const groups = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
            const deps = groups.flatMap((group) => Object.entries((manifest[group] ?? {}) as Record<string, unknown>).map(([name, version]) => `${name}@${String(version)} (${group})`));
            findings.push(`${file} declares: ${deps.join(', ') || 'no dependencies'}.`);
            evidenceItems.push({ evidence_id: createId('ev'), locator: file, note: 'Inspected declared dependency names and versions' });
          } catch {
            findings.push(`Could not parse ${file} as JSON.`);
          }
        }
        const routes = files.filter((file) => /(?:^|\/)(?:app|pages)\/.*(?:route|page|api\/[^/]+)\.[cm]?[jt]sx?$/.test(file));
        for (const file of routes) {
          if (!/(?:api|auth|session|login|signin)/i.test(file)) continue;
          const route = await runAgentTool(this.tools.getFileEvidence, { workspace_id: input.workspaceId, file_path: file, end_line: 100000 }, toolCtx) as { excerpt: string };
          const authRelated = /auth|session|login|sign.?in|cookie/i.test(`${file}\n${route.excerpt}`);
          findings.push(`Next.js route ${file}${authRelated ? ' contains authentication or session handling references' : ' was inspected'}.`);
          evidenceItems.push({ evidence_id: createId('ev'), locator: file, note: authRelated ? 'Inspected route with authentication/session references' : 'Inspected Next.js API route' });
        }
        if (routes.length === 0) findings.push('No Next.js route files were found in the discovered workspace files.');
        findings.push('Installed packages were not verified: node_modules is excluded by the read-only workspace policy; declared packages alone do not prove installation or absence.');
      }

      if (lowerTitle.includes('depend')) {
        const graph = (await runAgentTool(
          this.tools.getDependencyGraph,
          { workspace_id: input.workspaceId },
          toolCtx,
        )) as {
          nodes?: Array<{ scope: string; name: string; source_files: string[] }>;
          unresolved?: Array<{ name: string; source_file: string }>;
          cycles?: string[][];
          duplicates?: Array<{ name: string; versions: string[] }>;
        } | null;

        if (graph) {
          const direct = (graph.nodes ?? []).filter((n) => n.scope === 'direct').length;
          const dev = (graph.nodes ?? []).filter((n) => n.scope === 'dev').length;
          const transitive = (graph.nodes ?? []).filter((n) => n.scope === 'transitive').length;
          const unresolved = graph.unresolved ?? [];
          const cycles = graph.cycles ?? [];

          findings.push(
            `Dependencies: ${direct} direct, ${dev} dev, ${transitive} transitive, ${unresolved.length} unresolved, ${cycles.length} cycle(s).`,
          );
          if (unresolved.length > 0) {
            findings.push(
              `Unresolved references: ${unresolved.slice(0, 5).map((u) => u.name).join(', ')}.`,
            );
          }

          const sources = Array.from(
            new Set((graph.nodes ?? []).flatMap((n) => n.source_files)),
          ).slice(0, 5);
          for (const src of sources) {
            evidenceItems.push({
              evidence_id: createId('ev'),
              locator: src,
              note: 'Dependency manifest/lockfile',
            });
          }
        }
      } else if (lowerTitle.includes('architect') || lowerTitle.includes('module')) {
        const arch = (await runAgentTool(
          this.tools.getArchitectureSummary,
          { workspace_id: input.workspaceId },
          toolCtx,
        )) as {
          project_overview?: { name: string; file_count: number; chunk_count: number };
          important_modules?: Array<{
            claim: string;
            citations: Array<{ file_path: string; start_line?: number; end_line?: number }>;
          }>;
          entry_points?: Array<{
            claim: string;
            citations: Array<{ file_path: string }>;
          }>;
          uncertain_or_unsupported?: string[];
        } | null;

        if (arch?.project_overview) {
          findings.push(
            `Project "${arch.project_overview.name}" has ${arch.project_overview.file_count} indexed files (${arch.project_overview.chunk_count} chunks).`,
          );
        }
        for (const mod of (arch?.important_modules ?? []).slice(0, 4)) {
          findings.push(mod.claim);
          const c = mod.citations[0];
          if (c) {
            const loc = c.start_line
              ? `${c.file_path}:${c.start_line}-${c.end_line ?? c.start_line}`
              : c.file_path;
            evidenceItems.push({
              evidence_id: createId('ev'),
              locator: loc,
              note: mod.claim,
            });
          }
        }
        for (const u of (arch?.uncertain_or_unsupported ?? []).slice(0, 3)) {
          findings.push(`Uncertain: ${u}`);
        }
      } else if (lowerTitle.includes('search')) {
        const hits = (await runAgentTool(
          this.tools.searchWorkspace,
          {
            workspace_id: input.workspaceId,
            query: input.userRequest,
            limit: 5,
          },
          toolCtx,
        )) as LexicalSearchHit[];

        findings.push(`Lexical search returned ${hits.length} matching chunk(s).`);
        for (const hit of hits.slice(0, 4)) {
          findings.push(`Match in ${hit.provenance.locator} (score ${hit.score}).`);
          evidenceItems.push({
            evidence_id: createId('ev'),
            locator: hit.provenance.locator,
            note: `Lexical match (${hit.chunk_type})`,
          });
        }
      } else {
        // Default: inspect workspace index
        const index = (await runAgentTool(
          this.tools.getWorkspaceIndex,
          { workspace_id: input.workspaceId },
          toolCtx,
        )) as WorkspaceIndex;

        findings.push(
          `Workspace indexed (${index.file_count} files). Stack: ${index.stack.join(', ') || 'unavailable'}.`,
        );
        evidenceItems.push({
          evidence_id: createId('ev'),
          locator: `workspace:${input.workspaceId}`,
          note: `Workspace index (${index.status})`,
        });
      }

      const completedAt = new Date().toISOString();
      return {
        findings,
        evidenceItems,
        record: {
          agent_id: this.id,
          run_id: input.runId,
          task_id: input.taskId,
          status: 'completed',
          input_refs: [input.workspaceId],
          tool_calls: toolCalls,
          evidence_refs: evidenceItems.map((e) => e.evidence_id),
          findings,
          started_at: startedAt,
          completed_at: completedAt,
          errors,
        },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Workspace agent failed';
      errors.push(msg);
      const completedAt = new Date().toISOString();
      return {
        findings,
        evidenceItems,
        record: {
          agent_id: this.id,
          run_id: input.runId,
          task_id: input.taskId,
          status: 'failed',
          input_refs: [input.workspaceId],
          tool_calls: toolCalls,
          evidence_refs: [],
          findings,
          started_at: startedAt,
          completed_at: completedAt,
          errors,
        },
      };
    }
  }
}
