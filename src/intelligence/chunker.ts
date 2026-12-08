import crypto from 'node:crypto';
import path from 'node:path';
import type { FsContext, ReadOnlyFsGateway } from '../fs/readOnlyFsGateway.js';

export type ChunkType = 'source_code' | 'documentation' | 'config' | 'manifest';

export interface FileChunk {
  file_path: string;
  start_line: number;
  end_line: number;
  content_hash: string;
  chunk_type: ChunkType;
  content: string;
}

export interface ChunkingOptions {
  maxLinesPerChunk?: number;
  maxCharsPerChunk?: number;
}

const SUPPORTED_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.rs', '.go', '.java', '.kt', '.kts',
  '.json', '.yaml', '.yml', '.toml', '.md', '.txt',
  '.css', '.html', '.sql', '.sh',
]);

const MANIFEST_NAMES = new Set([
  'package.json',
  'tsconfig.json',
  'pyproject.toml',
  'requirements.txt',
  'Cargo.toml',
  'go.mod',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
]);

function classifyChunkType(relPath: string): ChunkType {
  const base = path.posix.basename(relPath);
  const ext = path.posix.extname(relPath).toLowerCase();
  if (MANIFEST_NAMES.has(base)) return 'manifest';
  if (ext === '.md' || ext === '.txt') return 'documentation';
  if (ext === '.json' || ext === '.yaml' || ext === '.yml' || ext === '.toml') {
    return 'config';
  }
  return 'source_code';
}

function isSupportedFile(relPath: string): boolean {
  const base = path.posix.basename(relPath);
  // Skip huge lockfiles from lexical text chunking (handled by manifestParser)
  if (
    base === 'package-lock.json' ||
    base === 'pnpm-lock.yaml' ||
    base === 'yarn.lock'
  ) {
    return false;
  }
  const ext = path.posix.extname(relPath).toLowerCase();
  return SUPPORTED_EXTENSIONS.has(ext) || MANIFEST_NAMES.has(base);
}

function isBoundaryLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed === '') return true;
  return /^(export\s+|function\s+|async\s+function\s+|class\s+|interface\s+|type\s+|def\s+|fn\s+|func\s+|#+\s)/.test(
    trimmed,
  );
}

export function chunkTextContent(
  filePath: string,
  content: string,
  options: ChunkingOptions = {},
): FileChunk[] {
  const maxLines = options.maxLinesPerChunk ?? 80;
  const maxChars = options.maxCharsPerChunk ?? 3200;
  const chunkType = classifyChunkType(filePath);

  const lines = content.split(/\r?\n/);
  if (lines.length === 0) return [];

  const chunks: FileChunk[] = [];
  let startIdx = 0;

  while (startIdx < lines.length) {
    let endIdx = startIdx;
    let charCount = 0;

    while (endIdx < lines.length) {
      const lineLen = (lines[endIdx]?.length ?? 0) + 1;
      const lineCount = endIdx - startIdx + 1;

      if (lineCount > 1 && (lineCount > maxLines || charCount + lineLen > maxChars)) {
        break;
      }

      charCount += lineLen;
      endIdx++;
    }

    // Try to snap backward to a clean structural boundary (within last 25% of chunk)
    if (endIdx < lines.length && endIdx - startIdx > 8) {
      const minSnap = startIdx + Math.floor((endIdx - startIdx) * 0.75);
      for (let probe = endIdx - 1; probe >= minSnap; probe--) {
        if (isBoundaryLine(lines[probe] ?? '')) {
          endIdx = probe;
          break;
        }
      }
      if (endIdx <= startIdx) {
        endIdx = startIdx + 1;
      }
    }

    const slice = lines.slice(startIdx, endIdx).join('\n');
    const hash = crypto.createHash('sha256').update(slice).digest('hex');

    chunks.push({
      file_path: filePath,
      start_line: startIdx + 1,
      end_line: endIdx,
      content_hash: `sha256:${hash}`,
      chunk_type: chunkType,
      content: slice,
    });

    startIdx = endIdx;
  }

  return chunks;
}

export function chunkWorkspaceFiles(
  fsGateway: ReadOnlyFsGateway,
  ctx: FsContext,
  files: string[],
  options: ChunkingOptions = {},
): FileChunk[] {
  const allChunks: FileChunk[] = [];

  for (const relPath of files) {
    if (!isSupportedFile(relPath)) continue;

    try {
      const readRes = fsGateway.readFile(ctx, relPath);
      const chunks = chunkTextContent(relPath, readRes.content, options);
      allChunks.push(...chunks);
    } catch {
      // Binary, oversized, or ignored files are skipped by ReadOnlyFsGateway
    }
  }

  return allChunks;
}
