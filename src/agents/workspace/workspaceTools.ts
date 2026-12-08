import { z } from 'zod';
import type { ReadOnlyFsGateway } from '../../fs/readOnlyFsGateway.js';
import type { WorkspaceIndexer } from '../../intelligence/workspaceIndexer.js';
import type { WorkspaceService } from '../../workspace/workspaceService.js';
import { walkWorkspace } from '../../intelligence/workspaceWalker.js';
import type { AgentTool } from '../mastraAdapter.js';

export interface WorkspaceToolDeps {
  workspaces: WorkspaceService;
  indexer: WorkspaceIndexer;
  fsGateway: ReadOnlyFsGateway;
}

const workspaceIdSchema = z.object({
  workspace_id: z.string().min(1),
});

const searchWorkspaceSchema = z.object({
  workspace_id: z.string().min(1),
  query: z.string().min(1),
  limit: z.number().int().min(1).max(20).optional(),
});

const fileEvidenceSchema = z.object({
  workspace_id: z.string().min(1),
  file_path: z.string().min(1),
  start_line: z.number().int().min(1).optional(),
  end_line: z.number().int().min(1).optional(),
});

export function createWorkspaceTools(deps: WorkspaceToolDeps) {
  const getWorkspaceIndex: AgentTool<z.infer<typeof workspaceIdSchema>, unknown> = {
    name: 'getWorkspaceIndex',
    description: 'Retrieve indexed project information for an authorized workspace.',
    inputSchema: workspaceIdSchema,
    async execute(input, ctx) {
      const ws = deps.workspaces.requireAuthorized(
        input.workspace_id,
        ctx.traceId,
        { type: 'agent', id: 'mastra_workspace_agent' },
      );
      let index = deps.indexer.getPersistedIndex(ws.id);
      if (!index) {
        index = deps.indexer.indexWorkspace(
          {
            workspaceId: ws.id,
            canonicalRoot: ws.canonical_root,
            traceId: ctx.traceId,
            actor: { type: 'agent', id: 'mastra_workspace_agent' },
          },
          ws.name,
        );
      }
      return index;
    },
  };

  const searchWorkspace: AgentTool<z.infer<typeof searchWorkspaceSchema>, unknown> = {
    name: 'searchWorkspace',
    description: 'Search indexed source chunks by keywords.',
    inputSchema: searchWorkspaceSchema,
    async execute(input, ctx) {
      const ws = deps.workspaces.requireAuthorized(
        input.workspace_id,
        ctx.traceId,
        { type: 'agent', id: 'mastra_workspace_agent' },
      );
      if (!deps.indexer.getPersistedIndex(ws.id)) {
        deps.indexer.indexWorkspace(
          {
            workspaceId: ws.id,
            canonicalRoot: ws.canonical_root,
            traceId: ctx.traceId,
            actor: { type: 'agent', id: 'mastra_workspace_agent' },
          },
          ws.name,
        );
      }
      return deps.indexer.search(ws.id, input.query, input.limit ?? 8);
    },
  };

  const getArchitectureSummary: AgentTool<z.infer<typeof workspaceIdSchema>, unknown> = {
    name: 'getArchitectureSummary',
    description: 'Retrieve evidence-backed architecture summary for the workspace.',
    inputSchema: workspaceIdSchema,
    async execute(input, ctx) {
      const index = (await getWorkspaceIndex.execute(input, ctx)) as {
        architecture_summary?: unknown;
      };
      return index.architecture_summary ?? null;
    },
  };

  const getDependencyGraph: AgentTool<z.infer<typeof workspaceIdSchema>, unknown> = {
    name: 'getDependencyGraph',
    description: 'Retrieve dependency nodes, edges, cycles, and unresolved references.',
    inputSchema: workspaceIdSchema,
    async execute(input, ctx) {
      const index = (await getWorkspaceIndex.execute(input, ctx)) as {
        dependency_graph?: unknown;
      };
      return index.dependency_graph ?? null;
    },
  };

  const getFileEvidence: AgentTool<z.infer<typeof fileEvidenceSchema>, unknown> = {
    name: 'getFileEvidence',
    description: 'Read a file slice through the read-only FS Gateway.',
    inputSchema: fileEvidenceSchema,
    async execute(input, ctx) {
      const ws = deps.workspaces.requireAuthorized(
        input.workspace_id,
        ctx.traceId,
        { type: 'agent', id: 'mastra_workspace_agent' },
      );
      const readRes = deps.fsGateway.readFile(
        {
          workspaceId: ws.id,
          canonicalRoot: ws.canonical_root,
          traceId: ctx.traceId,
          actor: { type: 'agent', id: 'mastra_workspace_agent' },
        },
        input.file_path,
      );
      const lines = readRes.content.split(/\r?\n/);
      const start = Math.max(1, input.start_line ?? 1);
      const end = Math.min(lines.length, input.end_line ?? Math.min(lines.length, start + 40));
      return {
        file_path: readRes.relative_path,
        start_line: start,
        end_line: end,
        sha256: readRes.sha256,
        excerpt: lines.slice(start - 1, end).join('\n'),
      };
    },
  };

  const listWorkspaceFiles: AgentTool<z.infer<typeof workspaceIdSchema>, string[]> = {
    name: 'listWorkspaceFiles',
    description: 'Discover workspace files through the authorized read-only gateway.',
    inputSchema: workspaceIdSchema,
    async execute(input, ctx) {
      const ws = deps.workspaces.requireAuthorized(input.workspace_id, ctx.traceId, { type: 'agent', id: 'mastra_workspace_agent' });
      return walkWorkspace(deps.fsGateway, { workspaceId: ws.id, canonicalRoot: ws.canonical_root, traceId: ctx.traceId, actor: { type: 'agent', id: 'mastra_workspace_agent' } }).files;
    },
  };

  return {
    getWorkspaceIndex,
    searchWorkspace,
    getArchitectureSummary,
    getDependencyGraph,
    getFileEvidence,
    listWorkspaceFiles,
  };
}
