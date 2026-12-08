import type Database from 'better-sqlite3';
import type { FsContext, ReadOnlyFsGateway } from '../fs/readOnlyFsGateway.js';
import type { WorkspaceIndex } from '../types/contracts.js';
import { SCHEMA_VERSION, nowRuntimeTimestamp } from '../utils/runtime.js';
import { analyzeArchitecture } from './architectureAnalyzer.js';
import { chunkWorkspaceFiles } from './chunker.js';
import { buildDependencyGraph } from './dependencyGraph.js';
import { LexicalIndex } from './lexicalIndex.js';
import { parseWorkspaceManifests } from './manifestParser.js';
import { detectWorkspaceStack } from './stackDetector.js';
import { walkWorkspace } from './workspaceWalker.js';

export class WorkspaceIndexer {
  private readonly db: Database.Database;
  private readonly fsGateway: ReadOnlyFsGateway;
  private readonly lexicalIndex: LexicalIndex;
  private readonly timezone: string;

  constructor(
    db: Database.Database,
    fsGateway: ReadOnlyFsGateway,
    timezone?: string,
  ) {
    this.db = db;
    this.fsGateway = fsGateway;
    this.lexicalIndex = new LexicalIndex(db);
    this.timezone = timezone || 'UTC';
  }

  indexWorkspace(ctx: FsContext, workspaceName: string): WorkspaceIndex {
    const walked = walkWorkspace(this.fsGateway, ctx);
    const stack = detectWorkspaceStack(this.fsGateway, ctx, walked.files);
    const manifests = parseWorkspaceManifests(this.fsGateway, ctx, walked.files);
    const dependencyGraph = buildDependencyGraph(manifests, workspaceName);
    const chunks = chunkWorkspaceFiles(this.fsGateway, ctx, walked.files);

    this.lexicalIndex.replaceWorkspaceChunks(ctx.workspaceId, chunks);

    const architecture = analyzeArchitecture({
      workspaceName,
      fsGateway: this.fsGateway,
      ctx,
      walked,
      stack,
      manifests,
      dependencyGraph,
      chunks,
    });

    const ts = nowRuntimeTimestamp(this.timezone);
    const stackNames = [
      ...stack.languages.map((l) => l.name),
      ...stack.frameworks.map((f) => f.name),
    ];

    const dependencies = dependencyGraph.nodes
      .filter((n) => n.scope !== 'root')
      .map((n) => ({
        name: n.name,
        ...(n.installed_version
          ? { version: n.installed_version }
          : n.declared_constraint
            ? { version: n.declared_constraint }
            : {}),
        source: n.source_files[0] ?? 'unknown',
      }));

    const indexRecord: WorkspaceIndex = {
      schema_version: SCHEMA_VERSION,
      workspace_id: ctx.workspaceId,
      status: 'indexed',
      indexed_at: {
        value: ts.utc,
        retrieved_at: ts.utc,
      },
      stack: stackNames,
      file_count: walked.files.length,
      dependencies,
      summary: `Indexed ${walked.files.length} files across ${walked.directories.length} directories (${chunks.length} chunks).`,
      chunk_count: chunks.length,
      stack_details: stack as unknown as Record<string, unknown>,
      dependency_graph: dependencyGraph as unknown as Record<string, unknown>,
      architecture_summary: architecture as unknown as Record<string, unknown>,
    };

    this.db
      .prepare(
        `INSERT INTO workspace_indexes (workspace_id, status, indexed_at, index_json)
         VALUES (?, 'indexed', ?, ?)
         ON CONFLICT(workspace_id) DO UPDATE SET
           status = excluded.status,
           indexed_at = excluded.indexed_at,
           index_json = excluded.index_json`,
      )
      .run(ctx.workspaceId, ts.utc, JSON.stringify(indexRecord));

    return indexRecord;
  }

  getPersistedIndex(workspaceId: string): WorkspaceIndex | null {
    const row = this.db
      .prepare('SELECT index_json FROM workspace_indexes WHERE workspace_id = ?')
      .get(workspaceId) as { index_json: string } | undefined;

    if (!row) return null;
    return JSON.parse(row.index_json) as WorkspaceIndex;
  }

  search(workspaceId: string, query: string, limit = 10) {
    return this.lexicalIndex.search(workspaceId, query, limit);
  }
}
