import path from 'node:path';
import type { FsContext, ReadOnlyFsGateway } from '../fs/readOnlyFsGateway.js';
import type { FileChunk } from './chunker.js';
import type { DependencyGraph } from './dependencyGraph.js';
import type { ParsedManifestResult } from './manifestParser.js';
import type { StackDetectionResult } from './stackDetector.js';
import type { WalkedWorkspace } from './workspaceWalker.js';

export interface EvidenceCitation {
  file_path: string;
  start_line?: number;
  end_line?: number;
}

export interface ArchitectureFinding {
  claim: string;
  citations: EvidenceCitation[];
}

export interface ArchitectureSummary {
  project_overview: {
    name: string;
    file_count: number;
    directory_count: number;
    chunk_count: number;
    citations: EvidenceCitation[];
  };
  languages_and_frameworks: {
    languages: StackDetectionResult['languages'];
    frameworks: StackDetectionResult['frameworks'];
  };
  entry_points: ArchitectureFinding[];
  main_directories: Array<{ path: string; file_count: number }>;
  important_modules: ArchitectureFinding[];
  dependency_relationships: {
    direct_count: number;
    dev_count: number;
    transitive_count: number;
    unresolved_count: number;
    cycle_count: number;
    citations: EvidenceCitation[];
  };
  configuration_and_build: ArchitectureFinding[];
  uncertain_or_unsupported: string[];
}

const KNOWN_ENTRY_FILENAMES = new Set([
  'src/index.ts',
  'src/main.ts',
  'src/server.ts',
  'src/app.ts',
  'src/app/page.tsx',
  'src/app/layout.tsx',
  'index.ts',
  'index.js',
  'main.py',
  'app.py',
  'main.go',
  'src/main.rs',
  'src/lib.rs',
]);

export function analyzeArchitecture(input: {
  workspaceName: string;
  fsGateway: ReadOnlyFsGateway;
  ctx: FsContext;
  walked: WalkedWorkspace;
  stack: StackDetectionResult;
  manifests: ParsedManifestResult[];
  dependencyGraph: DependencyGraph;
  chunks: FileChunk[];
}): ArchitectureSummary {
  const { workspaceName, fsGateway, ctx, walked, stack, manifests, dependencyGraph, chunks } = input;

  // 1. Project overview
  const overviewCitations: EvidenceCitation[] = stack.manifests
    .slice(0, 5)
    .map((m) => ({ file_path: m }));

  // 2. Entry points (only from actual files or package.json main/scripts)
  const entryPoints: ArchitectureFinding[] = [];
  const seenEntries = new Set<string>();

  for (const relPath of walked.files) {
    if (KNOWN_ENTRY_FILENAMES.has(relPath) && !seenEntries.has(relPath)) {
      seenEntries.add(relPath);
      const firstChunk = chunks.find((c) => c.file_path === relPath);
      entryPoints.push({
        claim: `Application entry/module file at ${relPath}`,
        citations: [
          {
            file_path: relPath,
            ...(firstChunk
              ? { start_line: firstChunk.start_line, end_line: firstChunk.end_line }
              : {}),
          },
        ],
      });
    }
  }

  for (const relPath of walked.files) {
    if (path.posix.basename(relPath) === 'package.json') {
      try {
        const pkg = JSON.parse(fsGateway.readFile(ctx, relPath).content) as {
          main?: string;
        };
        if (typeof pkg.main === 'string' && pkg.main.trim()) {
          const normalized = pkg.main.replace(/^\.\//, '');
          if (walked.files.includes(normalized) && !seenEntries.has(normalized)) {
            seenEntries.add(normalized);
            entryPoints.push({
              claim: `Package main entry point declared as ${pkg.main}`,
              citations: [{ file_path: relPath }, { file_path: normalized }],
            });
          }
        }
      } catch {
        // Handled in stackDetector ambiguous list
      }
    }
  }

  // 3. Main directories
  const dirCounts = new Map<string, number>();
  for (const f of walked.files) {
    const firstSlash = f.indexOf('/');
    const topDir = firstSlash === -1 ? '.' : f.slice(0, firstSlash);
    dirCounts.set(topDir, (dirCounts.get(topDir) ?? 0) + 1);
  }
  const mainDirectories = Array.from(dirCounts.entries())
    .map(([dirPath, file_count]) => ({ path: dirPath, file_count }))
    .sort((a, b) => b.file_count - a.file_count || a.path.localeCompare(b.path));

  // 4. Important modules (top source code files by chunk count, capped)
  const chunksByFile = new Map<string, FileChunk[]>();
  for (const chunk of chunks) {
    if (chunk.chunk_type !== 'source_code') continue;
    const list = chunksByFile.get(chunk.file_path) ?? [];
    list.push(chunk);
    chunksByFile.set(chunk.file_path, list);
  }
  const importantModules: ArchitectureFinding[] = Array.from(chunksByFile.entries())
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .slice(0, 10)
    .map(([filePath, fileChunks]) => {
      const first = fileChunks[0]!;
      const last = fileChunks[fileChunks.length - 1]!;
      return {
        claim: `Source module ${filePath} (${fileChunks.length} chunk${fileChunks.length === 1 ? '' : 's'})`,
        citations: [
          {
            file_path: filePath,
            start_line: first.start_line,
            end_line: last.end_line,
          },
        ],
      };
    });

  // 5. Dependency relationships
  const directCount = dependencyGraph.nodes.filter((n) => n.scope === 'direct').length;
  const devCount = dependencyGraph.nodes.filter((n) => n.scope === 'dev').length;
  const transitiveCount = dependencyGraph.nodes.filter((n) => n.scope === 'transitive').length;
  const depCitations: EvidenceCitation[] = manifests.map((m) => ({
    file_path: m.source_file,
  }));

  // 6. Configuration & build
  const configAndBuild: ArchitectureFinding[] = [
    ...stack.package_managers.map((pm) => ({
      claim: `Package manager: ${pm.name}`,
      citations: pm.evidence_files.map((f) => ({ file_path: f })),
    })),
    ...stack.build_tools.map((bt) => ({
      claim: `Build/test tool: ${bt.name}`,
      citations: bt.evidence_files.map((f) => ({ file_path: f })),
    })),
  ];

  // 7. Uncertain or unsupported findings (explicitly mark unknowns)
  const uncertain: string[] = [];
  for (const item of stack.unsupported_or_ambiguous) {
    uncertain.push(`${item.path}: ${item.reason}`);
  }
  for (const m of manifests) {
    for (const w of m.warnings) {
      uncertain.push(w);
    }
  }
  const hasLockfile = manifests.some(
    (m) =>
      m.source_file.endsWith('-lock.json') ||
      m.source_file.endsWith('-lock.yaml') ||
      m.source_file.endsWith('.lock'),
  );
  if (manifests.length > 0 && !hasLockfile) {
    uncertain.push(
      'Exact installed dependency versions are unavailable because no supported lockfile was found; only declared constraints are reported.',
    );
  }
  if (stack.languages.length === 0) {
    uncertain.push('No recognized language manifests were found in the workspace.');
  }
  if (entryPoints.length === 0) {
    uncertain.push('Application entry point could not be determined from known conventions.');
  }

  return {
    project_overview: {
      name: workspaceName,
      file_count: walked.files.length,
      directory_count: walked.directories.length,
      chunk_count: chunks.length,
      citations: overviewCitations,
    },
    languages_and_frameworks: {
      languages: stack.languages,
      frameworks: stack.frameworks,
    },
    entry_points: entryPoints,
    main_directories: mainDirectories,
    important_modules: importantModules,
    dependency_relationships: {
      direct_count: directCount,
      dev_count: devCount,
      transitive_count: transitiveCount,
      unresolved_count: dependencyGraph.unresolved.length,
      cycle_count: dependencyGraph.cycles.length,
      citations: depCitations,
    },
    configuration_and_build: configAndBuild,
    uncertain_or_unsupported: uncertain,
  };
}
