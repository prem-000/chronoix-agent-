import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AuditLogger } from '../audit/auditLogger.js';
import type {
  AuditActor,
  ErrorCode,
} from '../types/contracts.js';
import { loadWorkspaceIgnorePolicy, type IgnorePolicy } from './ignoreRules.js';

export interface FsEntry {
  name: string;
  relative_path: string;
  type: 'file' | 'directory';
  size_bytes?: number;
}

export interface FsReadResult {
  relative_path: string;
  canonical_path: string;
  content: string;
  size_bytes: number;
  sha256: string;
  retrieved_at: string;
}

export class FsGatewayError extends Error {
  readonly code: ErrorCode;
  readonly httpStatus: number;
  readonly reason: string;

  constructor(code: ErrorCode, httpStatus: number, message: string, reason: string) {
    super(message);
    this.name = 'FsGatewayError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.reason = reason;
  }
}

export interface FsContext {
  workspaceId: string;
  canonicalRoot: string;
  traceId: string;
  actor: AuditActor;
}

export interface FsGatewayOptions {
  maxFileSizeBytes?: number;
  maxDirDepth?: number;
}

function toPosixRelative(canonicalRoot: string, targetPath: string): string {
  const rel = path.relative(canonicalRoot, targetPath);
  return rel.split(path.sep).join('/');
}

/**
 * Checks whether `candidate` is strictly inside or equal to `canonicalRoot`.
 */
export function isPathInside(canonicalRoot: string, candidate: string): boolean {
  const rootNormalized = path.resolve(canonicalRoot);
  const candidateNormalized = path.resolve(candidate);
  const rel = path.relative(rootNormalized, candidateNormalized);
  if (rel === '') {
    return true;
  }
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Validates raw relative path input before any filesystem call.
 * Rejects null bytes, encoded traversal, UNC paths, and absolute escapes.
 */
function sanitizeRequestedRelativePath(rawPath: string): string {
  if (typeof rawPath !== 'string') {
    throw new FsGatewayError(
      'validation_error',
      400,
      'Path must be a string',
      'invalid_path_type',
    );
  }
  if (rawPath.includes('\0')) {
    throw new FsGatewayError(
      'forbidden_path',
      403,
      'Null byte detected in path',
      'null_byte_in_path',
    );
  }
  const lower = rawPath.toLowerCase();
  if (lower.includes('%2e') || lower.includes('%2f') || lower.includes('%5c')) {
    throw new FsGatewayError(
      'forbidden_path',
      403,
      'URL-encoded path traversal sequences are forbidden',
      'encoded_traversal',
    );
  }
  if (rawPath.startsWith('\\\\') || rawPath.startsWith('//')) {
    throw new FsGatewayError(
      'forbidden_path',
      403,
      'UNC paths are forbidden',
      'unc_path',
    );
  }
  if (path.isAbsolute(rawPath) || /^[a-zA-Z]:/.test(rawPath)) {
    throw new FsGatewayError(
      'forbidden_path',
      403,
      'Absolute paths are forbidden; provide a workspace-relative path',
      'absolute_path_rejected',
    );
  }
  return rawPath;
}

function isBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 8192);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) {
      return true;
    }
  }
  return false;
}

/**
 * Read-only by construction Filesystem Gateway (ADR-001).
 * Exposes ONLY read operations. No write, delete, rename, or chmod methods exist.
 */
export class ReadOnlyFsGateway {
  private readonly audit: AuditLogger;
  private readonly maxFileSizeBytes: number;
  private readonly maxDirDepth: number;

  constructor(audit: AuditLogger, options: FsGatewayOptions = {}) {
    this.audit = audit;
    this.maxFileSizeBytes = options.maxFileSizeBytes ?? 2 * 1024 * 1024;
    this.maxDirDepth = options.maxDirDepth ?? 32;
  }

  /**
   * Explicitly denies and audits any attempted write operation.
   */
  denyWriteAttempt(
    ctx: FsContext,
    requestedPath: string,
    operation: string,
  ): never {
    this.audit.append({
      trace_id: ctx.traceId,
      actor: ctx.actor,
      action: 'fs.write_denied',
      target: `${ctx.workspaceId}:${requestedPath}`,
      outcome: 'denied',
      details: {
        workspace_id: ctx.workspaceId,
        operation,
        reason: 'read_only_by_construction',
      },
    });

    throw new FsGatewayError(
      'write_denied',
      403,
      `Write operation '${operation}' is denied: Chronix workspaces are read-only by construction`,
      'read_only_by_construction',
    );
  }

  private auditDenied(
    ctx: FsContext,
    requestedPath: string,
    reason: string,
    extra: Record<string, unknown> = {},
  ): void {
    this.audit.append({
      trace_id: ctx.traceId,
      actor: ctx.actor,
      action: 'fs.access_denied',
      target: `${ctx.workspaceId}:${requestedPath}`,
      outcome: 'denied',
      details: {
        workspace_id: ctx.workspaceId,
        reason,
        ...extra,
      },
    });
  }

  /**
   * Canonicalizes and validates a relative path inside the workspace.
   * Enforces canonical bounds, symlink escape protection, and ignore/secret rules.
   */
  private resolveAndValidate(
    ctx: FsContext,
    rawRelativePath: string,
  ): {
    canonicalTarget: string;
    relativePosix: string;
    stat: fs.Stats;
    policy: IgnorePolicy;
  } {
    let cleanRel: string;
    try {
      cleanRel = sanitizeRequestedRelativePath(rawRelativePath);
    } catch (err) {
      const reason = err instanceof FsGatewayError ? err.reason : 'invalid_path';
      this.auditDenied(ctx, String(rawRelativePath), reason);
      throw err;
    }

    const candidatePath = path.resolve(ctx.canonicalRoot, cleanRel);
    if (!isPathInside(ctx.canonicalRoot, candidatePath)) {
      this.auditDenied(ctx, cleanRel, 'path_traversal_outside_root');
      throw new FsGatewayError(
        'forbidden_path',
        403,
        'Path resolves outside authorized workspace root',
        'path_traversal_outside_root',
      );
    }

    // Check intermediate segments for symlink escapes
    const relFromRoot = path.relative(ctx.canonicalRoot, candidatePath);
    if (relFromRoot !== '') {
      const segments = relFromRoot.split(path.sep).filter(Boolean);
      if (segments.length > this.maxDirDepth) {
        this.auditDenied(ctx, cleanRel, 'max_depth_exceeded', {
          depth: segments.length,
        });
        throw new FsGatewayError(
          'forbidden_path',
          403,
          'Path exceeds maximum directory depth',
          'max_depth_exceeded',
        );
      }

      let current = ctx.canonicalRoot;
      for (const seg of segments) {
        current = path.join(current, seg);
        let lstat: fs.Stats;
        try {
          lstat = fs.lstatSync(current);
        } catch {
          this.auditDenied(ctx, cleanRel, 'path_not_found');
          throw new FsGatewayError(
            'not_found',
            404,
            `Path not found: ${cleanRel}`,
            'path_not_found',
          );
        }

        if (lstat.isSymbolicLink()) {
          let realSeg: string;
          try {
            realSeg = fs.realpathSync(current);
          } catch {
            this.auditDenied(ctx, cleanRel, 'dangling_symlink');
            throw new FsGatewayError(
              'forbidden_path',
              403,
              'Symlink target cannot be resolved',
              'dangling_symlink',
            );
          }

          if (!isPathInside(ctx.canonicalRoot, realSeg)) {
            this.auditDenied(ctx, cleanRel, 'symlink_escape', {
              symlink_segment: seg,
            });
            throw new FsGatewayError(
              'forbidden_path',
              403,
              'Symlink target escapes authorized workspace root',
              'symlink_escape',
            );
          }
        }
      }
    }

    let canonicalTarget: string;
    try {
      canonicalTarget = fs.realpathSync(candidatePath);
    } catch {
      this.auditDenied(ctx, cleanRel, 'path_not_found');
      throw new FsGatewayError(
        'not_found',
        404,
        `Path not found: ${cleanRel}`,
        'path_not_found',
      );
    }

    if (!isPathInside(ctx.canonicalRoot, canonicalTarget)) {
      this.auditDenied(ctx, cleanRel, 'symlink_escape_canonical');
      throw new FsGatewayError(
        'forbidden_path',
        403,
        'Canonical path escapes authorized workspace root',
        'symlink_escape_canonical',
      );
    }

    const stat = fs.statSync(canonicalTarget);
    if (!stat.isFile() && !stat.isDirectory()) {
      this.auditDenied(ctx, cleanRel, 'special_file_forbidden');
      throw new FsGatewayError(
        'forbidden_path',
        403,
        'Special files (sockets, FIFOs, devices) are forbidden',
        'special_file_forbidden',
      );
    }

    const relativePosix = toPosixRelative(ctx.canonicalRoot, canonicalTarget);
    const policy = loadWorkspaceIgnorePolicy(ctx.canonicalRoot);

    if (relativePosix !== '') {
      const ignoreReason = policy.check(relativePosix, stat.isDirectory());
      if (ignoreReason) {
        this.auditDenied(ctx, relativePosix, ignoreReason);
        throw new FsGatewayError(
          'forbidden_path',
          403,
          `Access denied by ${ignoreReason}: ${relativePosix}`,
          ignoreReason,
        );
      }
    }

    return { canonicalTarget, relativePosix, stat, policy };
  }

  listDirectory(ctx: FsContext, relativePath = ''): FsEntry[] {
    const { canonicalTarget, relativePosix, stat, policy } =
      this.resolveAndValidate(ctx, relativePath);

    if (!stat.isDirectory()) {
      this.auditDenied(ctx, relativePosix, 'not_a_directory');
      throw new FsGatewayError(
        'validation_error',
        400,
        'Target path is not a directory',
        'not_a_directory',
      );
    }

    const dirents = fs.readdirSync(canonicalTarget, { withFileTypes: true });
    const entries: FsEntry[] = [];

    for (const dirent of dirents) {
      const childFull = path.join(canonicalTarget, dirent.name);
      let childReal: string;
      try {
        childReal = fs.realpathSync(childFull);
      } catch {
        continue; // skip dangling symlinks in listings
      }

      // Skip symlinks escaping workspace
      if (!isPathInside(ctx.canonicalRoot, childReal)) {
        continue;
      }

      let childStat: fs.Stats;
      try {
        childStat = fs.statSync(childReal);
      } catch {
        continue;
      }

      if (!childStat.isFile() && !childStat.isDirectory()) {
        continue;
      }

      const childRel = toPosixRelative(ctx.canonicalRoot, childFull);
      const isDir = childStat.isDirectory();
      if (policy.check(childRel, isDir) !== null) {
        continue;
      }

      entries.push({
        name: dirent.name,
        relative_path: childRel,
        type: isDir ? 'directory' : 'file',
        ...(isDir ? {} : { size_bytes: childStat.size }),
      });
    }

    entries.sort((a, b) => a.relative_path.localeCompare(b.relative_path));

    this.audit.append({
      trace_id: ctx.traceId,
      actor: ctx.actor,
      action: 'fs.list',
      target: `${ctx.workspaceId}:${relativePosix || '.'}`,
      outcome: 'allowed',
      details: {
        workspace_id: ctx.workspaceId,
        entry_count: entries.length,
      },
    });

    return entries;
  }

  readFile(ctx: FsContext, relativePath: string): FsReadResult {
    const { canonicalTarget, relativePosix, stat } = this.resolveAndValidate(
      ctx,
      relativePath,
    );

    if (!stat.isFile()) {
      this.auditDenied(ctx, relativePosix, 'not_a_file');
      throw new FsGatewayError(
        'validation_error',
        400,
        'Target path is not a regular file',
        'not_a_file',
      );
    }

    if (stat.size > this.maxFileSizeBytes) {
      this.auditDenied(ctx, relativePosix, 'file_too_large', {
        size_bytes: stat.size,
        max_bytes: this.maxFileSizeBytes,
      });
      throw new FsGatewayError(
        'forbidden_path',
        403,
        `File exceeds maximum allowed size (${this.maxFileSizeBytes} bytes)`,
        'file_too_large',
      );
    }

    const buf = fs.readFileSync(canonicalTarget);
    if (isBinaryBuffer(buf)) {
      this.auditDenied(ctx, relativePosix, 'binary_file_skipped');
      throw new FsGatewayError(
        'forbidden_path',
        403,
        'Binary files cannot be read as text',
        'binary_file_skipped',
      );
    }

    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    const content = buf.toString('utf8');

    // Audit log records path + hash only, NEVER file contents (SECURITY_AND_PRIVACY.md §4)
    this.audit.append({
      trace_id: ctx.traceId,
      actor: ctx.actor,
      action: 'fs.read',
      target: `${ctx.workspaceId}:${relativePosix}`,
      outcome: 'allowed',
      details: {
        workspace_id: ctx.workspaceId,
        size_bytes: stat.size,
        sha256,
      },
    });

    return {
      relative_path: relativePosix,
      canonical_path: canonicalTarget,
      content,
      size_bytes: stat.size,
      sha256,
      retrieved_at: new Date().toISOString(),
    };
  }

  /**
   * Computes a deterministic SHA-256 tree hash over all non-ignored, non-secret
   * regular files in the workspace. Used to verify zero workspace modifications.
   */
  computeWorkspaceTreeHash(canonicalRoot: string): string {
    const policy = loadWorkspaceIgnorePolicy(canonicalRoot);
    const records: string[] = [];

    const walk = (dirPath: string, depth: number): void => {
      if (depth > this.maxDirDepth) {
        return;
      }
      const dirents = fs.readdirSync(dirPath, { withFileTypes: true });
      dirents.sort((a, b) => a.name.localeCompare(b.name));

      for (const dirent of dirents) {
        const full = path.join(dirPath, dirent.name);
        let real: string;
        try {
          real = fs.realpathSync(full);
        } catch {
          continue;
        }
        if (!isPathInside(canonicalRoot, real)) {
          continue;
        }
        const stat = fs.statSync(real);
        const rel = toPosixRelative(canonicalRoot, full);
        if (stat.isDirectory()) {
          if (policy.check(rel, true) === null) {
            walk(real, depth + 1);
          }
        } else if (stat.isFile()) {
          if (policy.check(rel, false) === null) {
            const fileHash = crypto
              .createHash('sha256')
              .update(fs.readFileSync(real))
              .digest('hex');
            records.push(`${rel}:${stat.size}:${fileHash}`);
          }
        }
      }
    };

    walk(canonicalRoot, 0);
    return crypto.createHash('sha256').update(records.join('\n')).digest('hex');
  }
}
