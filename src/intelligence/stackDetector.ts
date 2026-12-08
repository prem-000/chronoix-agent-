import path from 'node:path';
import type { FsContext, ReadOnlyFsGateway } from '../fs/readOnlyFsGateway.js';

export type DetectionConfidence = 'high' | 'medium' | 'low';

export interface DetectedTechnology {
  name: string;
  confidence: DetectionConfidence;
  evidence_files: string[];
}

export interface AmbiguousTechnology {
  path: string;
  reason: string;
}

export interface StackDetectionResult {
  languages: DetectedTechnology[];
  frameworks: DetectedTechnology[];
  package_managers: DetectedTechnology[];
  build_tools: DetectedTechnology[];
  manifests: string[];
  unsupported_or_ambiguous: AmbiguousTechnology[];
}

const KNOWN_NODE_FRAMEWORKS: Record<string, string> = {
  next: 'Next.js',
  react: 'React',
  hono: 'Hono',
  express: 'Express',
  fastify: 'Fastify',
  '@nestjs/core': 'NestJS',
  vue: 'Vue',
  svelte: 'Svelte',
  '@mastra/core': 'Mastra',
  '@langchain/langgraph': 'LangGraph.js',
};

const KNOWN_NODE_BUILD_TOOLS: Record<string, string> = {
  typescript: 'TypeScript',
  vite: 'Vite',
  vitest: 'Vitest',
  webpack: 'Webpack',
  esbuild: 'esbuild',
  tsx: 'tsx',
  jest: 'Jest',
};

const KNOWN_PYTHON_FRAMEWORKS: Record<string, string> = {
  fastapi: 'FastAPI',
  django: 'Django',
  flask: 'Flask',
  pytest: 'pytest',
};

function addTech(
  map: Map<string, { confidence: DetectionConfidence; evidence: Set<string> }>,
  name: string,
  confidence: DetectionConfidence,
  evidenceFile: string,
): void {
  const existing = map.get(name);
  if (!existing) {
    map.set(name, { confidence, evidence: new Set([evidenceFile]) });
    return;
  }
  existing.evidence.add(evidenceFile);
  if (
    confidence === 'high' ||
    (confidence === 'medium' && existing.confidence === 'low')
  ) {
    existing.confidence = confidence;
  }
}

function toSortedArray(
  map: Map<string, { confidence: DetectionConfidence; evidence: Set<string> }>,
): DetectedTechnology[] {
  return Array.from(map.entries())
    .map(([name, info]) => ({
      name,
      confidence: info.confidence,
      evidence_files: Array.from(info.evidence).sort(),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Detects languages, frameworks, package managers, and build tools
 * strictly from manifests and config files read through ReadOnlyFsGateway.
 */
export function detectWorkspaceStack(
  fsGateway: ReadOnlyFsGateway,
  ctx: FsContext,
  files: string[],
): StackDetectionResult {
  const languages = new Map<string, { confidence: DetectionConfidence; evidence: Set<string> }>();
  const frameworks = new Map<string, { confidence: DetectionConfidence; evidence: Set<string> }>();
  const packageManagers = new Map<string, { confidence: DetectionConfidence; evidence: Set<string> }>();
  const buildTools = new Map<string, { confidence: DetectionConfidence; evidence: Set<string> }>();
  const manifests: string[] = [];
  const unsupportedOrAmbiguous: AmbiguousTechnology[] = [];

  for (const relPath of files) {
    const base = path.posix.basename(relPath);

    if (base === 'package.json') {
      manifests.push(relPath);
      addTech(languages, 'JavaScript/Node.js', 'high', relPath);
      try {
        const raw = fsGateway.readFile(ctx, relPath).content;
        const pkg = JSON.parse(raw) as {
          dependencies?: Record<string, unknown>;
          devDependencies?: Record<string, unknown>;
          packageManager?: string;
        };
        const allDeps = {
          ...(pkg.dependencies ?? {}),
          ...(pkg.devDependencies ?? {}),
        };
        for (const depName of Object.keys(allDeps)) {
          const fw = KNOWN_NODE_FRAMEWORKS[depName];
          if (fw) {
            addTech(frameworks, fw, 'high', relPath);
          }
          const bt = KNOWN_NODE_BUILD_TOOLS[depName];
          if (bt) {
            addTech(buildTools, bt, 'high', relPath);
            if (depName === 'typescript') {
              addTech(languages, 'TypeScript', 'high', relPath);
            }
          }
        }
        if (typeof pkg.packageManager === 'string') {
          if (pkg.packageManager.startsWith('pnpm')) {
            addTech(packageManagers, 'pnpm', 'high', relPath);
          } else if (pkg.packageManager.startsWith('npm')) {
            addTech(packageManagers, 'npm', 'high', relPath);
          } else if (pkg.packageManager.startsWith('yarn')) {
            addTech(packageManagers, 'yarn', 'high', relPath);
          }
        }
      } catch {
        unsupportedOrAmbiguous.push({
          path: relPath,
          reason: 'Malformed JSON in package.json',
        });
      }
    } else if (base === 'tsconfig.json' || /^tsconfig\..+\.json$/.test(base)) {
      manifests.push(relPath);
      addTech(languages, 'TypeScript', 'high', relPath);
      addTech(buildTools, 'TypeScript', 'high', relPath);
    } else if (base === 'package-lock.json') {
      manifests.push(relPath);
      addTech(packageManagers, 'npm', 'high', relPath);
    } else if (base === 'pnpm-lock.yaml') {
      manifests.push(relPath);
      addTech(packageManagers, 'pnpm', 'high', relPath);
    } else if (base === 'yarn.lock') {
      manifests.push(relPath);
      addTech(packageManagers, 'yarn', 'high', relPath);
    } else if (base === 'pyproject.toml') {
      manifests.push(relPath);
      addTech(languages, 'Python', 'high', relPath);
      try {
        const content = fsGateway.readFile(ctx, relPath).content.toLowerCase();
        if (content.includes('[tool.poetry]')) {
          addTech(packageManagers, 'poetry', 'high', relPath);
        } else if (content.includes('[project]')) {
          addTech(packageManagers, 'pip/pyproject', 'medium', relPath);
        }
        for (const [pkg, fw] of Object.entries(KNOWN_PYTHON_FRAMEWORKS)) {
          const pkgRegex = new RegExp(`["']${pkg}(?:[<>=!~\\s"']|$)`, 'i');
          if (pkgRegex.test(content)) {
            addTech(frameworks, fw, 'medium', relPath);
          }
        }
      } catch {
        unsupportedOrAmbiguous.push({
          path: relPath,
          reason: 'Could not read pyproject.toml',
        });
      }
    } else if (base === 'requirements.txt') {
      manifests.push(relPath);
      addTech(languages, 'Python', 'high', relPath);
      addTech(packageManagers, 'pip', 'high', relPath);
      try {
        const content = fsGateway.readFile(ctx, relPath).content;
        for (const line of content.split(/\r?\n/)) {
          const clean = line.trim().split('#')[0]?.trim() ?? '';
          if (!clean) continue;
          const pkgName = clean.split(/[<>=!~;\s[]/)[0]?.toLowerCase() ?? '';
          const fw = KNOWN_PYTHON_FRAMEWORKS[pkgName];
          if (fw) {
            addTech(frameworks, fw, 'high', relPath);
          }
        }
      } catch {
        unsupportedOrAmbiguous.push({
          path: relPath,
          reason: 'Could not read requirements.txt',
        });
      }
    } else if (base === 'Cargo.toml') {
      manifests.push(relPath);
      addTech(languages, 'Rust', 'high', relPath);
      addTech(packageManagers, 'cargo', 'high', relPath);
    } else if (base === 'go.mod') {
      manifests.push(relPath);
      addTech(languages, 'Go', 'high', relPath);
      addTech(packageManagers, 'go modules', 'high', relPath);
    } else if (base === 'pom.xml') {
      manifests.push(relPath);
      addTech(languages, 'Java', 'high', relPath);
      addTech(buildTools, 'Maven', 'high', relPath);
    } else if (base === 'build.gradle' || base === 'build.gradle.kts') {
      manifests.push(relPath);
      addTech(languages, base.endsWith('.kts') ? 'Kotlin/Java' : 'Java', 'high', relPath);
      addTech(buildTools, 'Gradle', 'high', relPath);
    } else if (/^(vite|vitest|webpack)\.config\.(ts|js|mjs|cjs)$/.test(base)) {
      const toolName = base.startsWith('vitest')
        ? 'Vitest'
        : base.startsWith('vite')
          ? 'Vite'
          : 'Webpack';
      addTech(buildTools, toolName, 'high', relPath);
    } else if (base === 'next.config.js' || base === 'next.config.mjs' || base === 'next.config.ts') {
      addTech(frameworks, 'Next.js', 'high', relPath);
    }
  }

  return {
    languages: toSortedArray(languages),
    frameworks: toSortedArray(frameworks),
    package_managers: toSortedArray(packageManagers),
    build_tools: toSortedArray(buildTools),
    manifests: manifests.sort(),
    unsupported_or_ambiguous: unsupportedOrAmbiguous,
  };
}
