import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { AuditLogger } from '../audit/auditLogger.js';
import type { ReadOnlyFsGateway } from '../fs/readOnlyFsGateway.js';
import {
  type AuditActor,
  type ErrorCode,
  type WorkspaceIndex,
  type WorkspaceRecord,
  type WorkspaceStatus,
} from '../types/contracts.js';
import {
  SCHEMA_VERSION,
  createId,
  nowRuntimeTimestamp,
} from '../utils/runtime.js';

export class WorkspaceError extends Error {
  readonly code: ErrorCode;
  readonly httpStatus: number;

  constructor(code: ErrorCode, httpStatus: number, message: string) {
    super(message);
    this.name = 'WorkspaceError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

interface WorkspaceRow {
  id: string;
  name: string;
  root_path: string;
  canonical_root: string;
  status: string;
  tree_hash: string;
  authorized_at: string;
  revoked_at: string | null;
  metadata_json: string;
  owner_id?: string;
}

function normalizeAliases(aliases?: string[]): string[] {
  if (!Array.isArray(aliases)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of aliases) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}

export function extractWorkspaceAliases(record: WorkspaceRecord): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (val: unknown) => {
    if (typeof val !== 'string') return;
    const trimmed = val.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  };
  const meta = record.metadata ?? {};
  if (Array.isArray(meta.aliases)) {
    for (const item of meta.aliases) add(item);
  }
  add(meta.alias);
  add(meta.project_name);
  add(meta.projectName);
  return out;
}

function rowToRecord(row: WorkspaceRow): WorkspaceRecord & { owner_id: string } {
  return {
    id: row.id,
    name: row.name,
    root_path: row.root_path,
    canonical_root: row.canonical_root,
    status: row.status as WorkspaceStatus,
    tree_hash: row.tree_hash,
    authorized_at: row.authorized_at,
    revoked_at: row.revoked_at,
    metadata: JSON.parse(row.metadata_json) as Record<string, unknown>,
    owner_id: row.owner_id ?? 'local_user',
  };
}

export class WorkspaceService {
  private readonly db: Database.Database;
  private readonly audit: AuditLogger;
  private readonly fsGateway: ReadOnlyFsGateway;
  private readonly timezone: string;

  constructor(
    db: Database.Database,
    audit: AuditLogger,
    fsGateway: ReadOnlyFsGateway,
    timezone?: string,
  ) {
    this.db = db;
    this.audit = audit;
    this.fsGateway = fsGateway;
    this.timezone = timezone || 'UTC';
  }

  authorize(input: {
    path: string;
    name?: string;
    aliases?: string[];
    metadata?: Record<string, unknown>;
    traceId: string;
    actor: AuditActor;
    ownerId?: string;
  }): WorkspaceRecord & { owner_id: string } {
    const requestedPath = input.path?.trim();
    if (!requestedPath) {
      throw new WorkspaceError('validation_error', 400, 'Workspace path is required');
    }

    let canonicalRoot: string;
    try {
      canonicalRoot = fs.realpathSync(path.resolve(requestedPath));
    } catch {
      this.audit.append({
        trace_id: input.traceId,
        actor: input.actor,
        action: 'fs.access_denied',
        target: requestedPath,
        outcome: 'denied',
        details: { reason: 'workspace_path_not_found' },
      });
      throw new WorkspaceError(
        'forbidden_path',
        403,
        `Workspace path does not exist: ${requestedPath}`,
      );
    }

    const stat = fs.statSync(canonicalRoot);
    if (!stat.isDirectory()) {
      this.audit.append({
        trace_id: input.traceId,
        actor: input.actor,
        action: 'fs.access_denied',
        target: canonicalRoot,
        outcome: 'denied',
        details: { reason: 'workspace_not_a_directory' },
      });
      throw new WorkspaceError(
        'validation_error',
        400,
        'Workspace path must be a directory',
      );
    }

    const existing = this.db
      .prepare('SELECT * FROM workspaces WHERE canonical_root = ?')
      .get(canonicalRoot) as WorkspaceRow | undefined;

    const ts = nowRuntimeTimestamp(this.timezone);
    const treeHash = this.fsGateway.computeWorkspaceTreeHash(canonicalRoot);
    const displayName = input.name?.trim() || path.basename(canonicalRoot) || canonicalRoot;
    const incomingAliases = normalizeAliases(input.aliases);
    const mergeMetadata = (base: Record<string, unknown>): Record<string, unknown> => {
      const next: Record<string, unknown> = {
        ...base,
        ...(input.metadata ?? {}),
      };
      if (incomingAliases.length > 0) {
        const existingAliases = Array.isArray(base.aliases)
          ? base.aliases.filter((a): a is string => typeof a === 'string')
          : [];
        next.aliases = normalizeAliases([...existingAliases, ...incomingAliases]);
      }
      return next;
    };

    if (existing) {
      if (existing.status === 'authorized') {
        if (incomingAliases.length > 0 || (input.metadata && Object.keys(input.metadata).length > 0)) {
          const existingRecord = rowToRecord(existing);
          const merged = mergeMetadata(existingRecord.metadata);
          this.db
            .prepare('UPDATE workspaces SET metadata_json = ? WHERE id = ?')
            .run(JSON.stringify(merged), existing.id);
          return this.getById(existing.id);
        }
        return rowToRecord(existing);
      }

      // Re-authorize previously revoked workspace
      const merged = mergeMetadata(JSON.parse(existing.metadata_json) as Record<string, unknown>);
      this.db
        .prepare(
          `UPDATE workspaces
           SET name = ?, root_path = ?, status = 'authorized', tree_hash = ?, authorized_at = ?, revoked_at = NULL, metadata_json = ?
           WHERE id = ?`,
        )
        .run(displayName, requestedPath, treeHash, ts.utc, JSON.stringify(merged), existing.id);

      const updated = this.getById(existing.id);
      this.audit.append({
        trace_id: input.traceId,
        actor: input.actor,
        action: 'workspace.authorized',
        target: updated.id,
        outcome: 'allowed',
        details: {
          canonical_root: canonicalRoot,
          tree_hash: treeHash,
          reauthorized: true,
        },
      });
      return updated;
    }

    const id = createId('ws');
    const ownerId = input.ownerId ?? 'local_user';
    const initialMetadata = mergeMetadata({});
    this.db
      .prepare(
        `INSERT INTO workspaces (
          id, name, root_path, canonical_root, status, tree_hash, authorized_at, revoked_at, metadata_json, owner_id
        ) VALUES (?, ?, ?, ?, 'authorized', ?, ?, NULL, ?, ?)`,
      )
      .run(id, displayName, requestedPath, canonicalRoot, treeHash, ts.utc, JSON.stringify(initialMetadata), ownerId);

    const created = this.getById(id);

    this.audit.append({
      trace_id: input.traceId,
      actor: input.actor,
      action: 'workspace.authorized',
      target: id,
      outcome: 'allowed',
      details: {
        canonical_root: canonicalRoot,
        tree_hash: treeHash,
        mode: 'read_only',
      },
    });

    return created;
  }

  list(includeRevoked = false, ownerId?: string): Array<WorkspaceRecord & { owner_id: string }> {
    if (ownerId) {
      const rows = includeRevoked
        ? (this.db
            .prepare('SELECT * FROM workspaces WHERE owner_id = ? ORDER BY authorized_at DESC')
            .all(ownerId) as WorkspaceRow[])
        : (this.db
            .prepare(
              "SELECT * FROM workspaces WHERE owner_id = ? AND status = 'authorized' ORDER BY authorized_at DESC",
            )
            .all(ownerId) as WorkspaceRow[]);
      return rows.map(rowToRecord);
    }
    const rows = includeRevoked
      ? (this.db.prepare('SELECT * FROM workspaces ORDER BY authorized_at DESC').all() as WorkspaceRow[])
      : (this.db
          .prepare("SELECT * FROM workspaces WHERE status = 'authorized' ORDER BY authorized_at DESC")
          .all() as WorkspaceRow[]);

    return rows.map(rowToRecord);
  }

  getById(id: string): WorkspaceRecord & { owner_id: string } {
    const row = this.db
      .prepare('SELECT * FROM workspaces WHERE id = ?')
      .get(id) as WorkspaceRow | undefined;

    if (!row) {
      throw new WorkspaceError('workspace_not_found', 404, `Workspace not found: ${id}`);
    }
    return rowToRecord(row);
  }

  requireAuthorized(
    id: string,
    traceId: string,
    actor: AuditActor,
    ownerId?: string,
  ): WorkspaceRecord & { owner_id: string } {
    const ws = this.getById(id);
    if (ownerId && ws.owner_id !== ownerId) {
      this.audit.append({
        trace_id: traceId,
        actor,
        action: 'fs.access_denied',
        target: id,
        outcome: 'denied',
        details: { reason: 'cross_tenant_access_denied' },
      });
      throw new WorkspaceError(
        'unauthorized',
        403,
        `Access denied: workspace ${id} does not belong to the authenticated tenant`,
      );
    }
    if (ws.status !== 'authorized') {
      this.audit.append({
        trace_id: traceId,
        actor,
        action: 'fs.access_denied',
        target: id,
        outcome: 'denied',
        details: { reason: 'workspace_revoked' },
      });
      throw new WorkspaceError(
        'unauthorized',
        403,
        `Workspace authorization has been revoked: ${id}`,
      );
    }
    return ws;
  }

  registerAliases(
    id: string,
    aliases: string[],
    traceId: string,
    actor: AuditActor,
    ownerId?: string,
  ): WorkspaceRecord & { owner_id: string } {
    const ws = this.requireAuthorized(id, traceId, actor, ownerId);
    const existingAliases = extractWorkspaceAliases(ws);
    const mergedAliases = normalizeAliases([...existingAliases, ...aliases]);
    const nextMeta = { ...ws.metadata, aliases: mergedAliases };
    this.db
      .prepare('UPDATE workspaces SET metadata_json = ? WHERE id = ?')
      .run(JSON.stringify(nextMeta), id);
    this.audit.append({
      trace_id: traceId,
      actor,
      action: 'settings.changed',
      target: id,
      outcome: 'allowed',
      details: { aliases_count: mergedAliases.length },
    });
    return this.getById(id);
  }

  revoke(id: string, traceId: string, actor: AuditActor): WorkspaceRecord {
    const ws = this.getById(id);
    if (ws.status === 'revoked') {
      return ws;
    }
    const ts = nowRuntimeTimestamp(this.timezone);
    this.db
      .prepare("UPDATE workspaces SET status = 'revoked', revoked_at = ? WHERE id = ?")
      .run(ts.utc, id);

    this.audit.append({
      trace_id: traceId,
      actor,
      action: 'workspace.revoked',
      target: id,
      outcome: 'allowed',
      details: {
        canonical_root: ws.canonical_root,
        note: 'Authorization revoked; workspace files untouched',
      },
    });

    return this.getById(id);
  }

  verifyIntegrity(
    id: string,
    traceId: string,
    actor: AuditActor,
  ): {
    workspace_id: string;
    expected_hash: string;
    actual_hash: string;
    unchanged: boolean;
  } {
    const ws = this.requireAuthorized(id, traceId, actor);
    const actualHash = this.fsGateway.computeWorkspaceTreeHash(ws.canonical_root);
    const unchanged = actualHash === ws.tree_hash;

    this.audit.append({
      trace_id: traceId,
      actor,
      action: unchanged
        ? 'workspace.integrity_verified'
        : 'workspace.integrity_mismatch',
      target: id,
      outcome: unchanged ? 'allowed' : 'error',
      details: {
        expected_hash: ws.tree_hash,
        actual_hash: actualHash,
      },
    });

    return {
      workspace_id: id,
      expected_hash: ws.tree_hash,
      actual_hash: actualHash,
      unchanged,
    };
  }

  /**
   * Returns Phase 1 workspace index placeholder (populated in Phase 2).
   */
  getIndex(id: string, traceId: string, actor: AuditActor): WorkspaceIndex {
    const ws = this.requireAuthorized(id, traceId, actor);
    const ts = nowRuntimeTimestamp(this.timezone);
    return {
      schema_version: SCHEMA_VERSION,
      workspace_id: ws.id,
      status: 'not_indexed',
      indexed_at: {
        status: 'unavailable',
        reason: 'Workspace indexing is scheduled for Phase 2',
        attempted_at: ts.utc,
      },
      stack: [],
      file_count: 0,
      dependencies: [],
      summary: {
        status: 'unavailable',
        reason: 'Workspace indexing is scheduled for Phase 2',
        attempted_at: ts.utc,
      },
    };
  }
}
