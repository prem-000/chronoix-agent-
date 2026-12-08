import type { FsContext, FsEntry, ReadOnlyFsGateway } from '../fs/readOnlyFsGateway.js';

export interface WalkedWorkspace {
  files: string[];
  directories: string[];
}

/**
 * Traverses an authorized workspace strictly through ReadOnlyFsGateway.
 */
export function walkWorkspace(
  fsGateway: ReadOnlyFsGateway,
  ctx: FsContext,
  options: { maxDepth?: number; maxFiles?: number; maxTotalBytes?: number } = {},
): WalkedWorkspace {
  const maxDepth = options.maxDepth ?? 16;
  const maxFiles = options.maxFiles ?? 5000;
  const maxTotalBytes = options.maxTotalBytes ?? 25 * 1024 * 1024;
  let totalBytes = 0;
  const files: string[] = [];
  const directories: string[] = [];

  const visit = (relDir: string, depth: number): void => {
    if (depth > maxDepth || files.length >= maxFiles || totalBytes >= maxTotalBytes) {
      return;
    }
    let entries: FsEntry[];
    try {
      entries = fsGateway.listDirectory(ctx, relDir);
    } catch {
      return;
    }

    for (const entry of entries) {
      if (files.length >= maxFiles || totalBytes >= maxTotalBytes) {
        break;
      }
      if (entry.type === 'directory') {
        directories.push(entry.relative_path);
        visit(entry.relative_path, depth + 1);
      } else {
        const size = entry.size_bytes ?? 0;
        if (totalBytes + size > maxTotalBytes) {
          continue;
        }
        totalBytes += size;
        files.push(entry.relative_path);
      }
    }
  };

  visit('', 0);
  files.sort();
  directories.sort();
  return { files, directories };
}
