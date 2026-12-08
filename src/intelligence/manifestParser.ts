import path from 'node:path';
import type { FsContext, ReadOnlyFsGateway } from '../fs/readOnlyFsGateway.js';

export type DependencyScope = 'direct' | 'dev' | 'transitive';

export interface ParsedDependency {
  name: string;
  declared_constraint: string | null;
  installed_version: string | null;
  scope: DependencyScope;
  package_manager: string;
  source_file: string;
  dependencies?: string[];
}

export interface ParsedManifestResult {
  package_name: string | null;
  package_manager: string;
  source_file: string;
  dependencies: ParsedDependency[];
  warnings: string[];
}

function parsePackageJson(
  sourceFile: string,
  content: string,
): ParsedManifestResult {
  const warnings: string[] = [];
  let pkg: Record<string, unknown>;
  try {
    pkg = JSON.parse(content) as Record<string, unknown>;
  } catch {
    return {
      package_name: null,
      package_manager: 'npm',
      source_file: sourceFile,
      dependencies: [],
      warnings: [`Malformed JSON in ${sourceFile}`],
    };
  }

  const pkgName = typeof pkg.name === 'string' ? pkg.name : null;
  const deps: ParsedDependency[] = [];

  const addGroup = (raw: unknown, scope: 'direct' | 'dev') => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    for (const [name, ver] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof ver !== 'string') {
        warnings.push(`Non-string version constraint for ${name} in ${sourceFile}`);
        continue;
      }
      // Never treat a declared version range as an installed version
      deps.push({
        name,
        declared_constraint: ver,
        installed_version: null,
        scope,
        package_manager: 'npm',
        source_file: sourceFile,
      });
    }
  };

  addGroup(pkg.dependencies, 'direct');
  addGroup(pkg.devDependencies, 'dev');

  return {
    package_name: pkgName,
    package_manager: 'npm',
    source_file: sourceFile,
    dependencies: deps,
    warnings,
  };
}

function parsePackageLockJson(
  sourceFile: string,
  content: string,
): ParsedManifestResult {
  const warnings: string[] = [];
  let lock: Record<string, unknown>;
  try {
    lock = JSON.parse(content) as Record<string, unknown>;
  } catch {
    return {
      package_name: null,
      package_manager: 'npm',
      source_file: sourceFile,
      dependencies: [],
      warnings: [`Malformed JSON in ${sourceFile}`],
    };
  }

  const deps: ParsedDependency[] = [];
  const rootName = typeof lock.name === 'string' ? lock.name : null;

  // Lockfile v2 / v3 (`packages` map)
  if (lock.packages && typeof lock.packages === 'object') {
    const packages = lock.packages as Record<string, Record<string, unknown>>;
    const rootPkg = packages[''] ?? {};
    const directSet = new Set<string>(
      Object.keys((rootPkg.dependencies as Record<string, unknown>) ?? {}),
    );
    const devSet = new Set<string>(
      Object.keys((rootPkg.devDependencies as Record<string, unknown>) ?? {}),
    );

    for (const [pkgPath, entry] of Object.entries(packages)) {
      if (pkgPath === '' || !entry || typeof entry !== 'object') continue;
      const parts = pkgPath.split('node_modules/');
      const name = parts[parts.length - 1];
      if (!name) continue;

      const version = typeof entry.version === 'string' ? entry.version : null;
      const isTopLevel = parts.length === 2;
      const scope: DependencyScope =
        isTopLevel && directSet.has(name)
          ? 'direct'
          : isTopLevel && devSet.has(name)
            ? 'dev'
            : 'transitive';

      const subDeps = entry.dependencies && typeof entry.dependencies === 'object'
        ? Object.keys(entry.dependencies as Record<string, unknown>)
        : [];

      deps.push({
        name,
        declared_constraint: null,
        installed_version: version,
        scope,
        package_manager: 'npm',
        source_file: sourceFile,
        dependencies: subDeps,
      });
    }
  } else if (lock.dependencies && typeof lock.dependencies === 'object') {
    // Lockfile v1 fallback
    const walkV1 = (
      obj: Record<string, Record<string, unknown>>,
      isTop: boolean,
    ) => {
      for (const [name, entry] of Object.entries(obj)) {
        const version = typeof entry.version === 'string' ? entry.version : null;
        const requires = entry.requires && typeof entry.requires === 'object'
          ? Object.keys(entry.requires as Record<string, unknown>)
          : [];
        deps.push({
          name,
          declared_constraint: null,
          installed_version: version,
          scope: isTop ? (entry.dev ? 'dev' : 'direct') : 'transitive',
          package_manager: 'npm',
          source_file: sourceFile,
          dependencies: requires,
        });
        if (entry.dependencies && typeof entry.dependencies === 'object') {
          walkV1(entry.dependencies as Record<string, Record<string, unknown>>, false);
        }
      }
    };
    walkV1(lock.dependencies as Record<string, Record<string, unknown>>, true);
  } else {
    warnings.push(`Unrecognized package-lock.json structure in ${sourceFile}`);
  }

  return {
    package_name: rootName,
    package_manager: 'npm',
    source_file: sourceFile,
    dependencies: deps,
    warnings,
  };
}

function parsePnpmLockYaml(
  sourceFile: string,
  content: string,
): ParsedManifestResult {
  const deps: ParsedDependency[] = [];
  const warnings: string[] = [];
  const lines = content.split(/\r?\n/);

  let inPackages = false;
  let currentPkg: string | null = null;
  let currentDeps: string[] = [];
  let inPkgDeps = false;

  const flushPkg = () => {
    if (!currentPkg) return;
    const cleaned = currentPkg.replace(/^\/+/, '').replace(/['"]/g, '');
    const lastAt = cleaned.lastIndexOf('@');
    if (lastAt > 0) {
      const name = cleaned.slice(0, lastAt);
      const version = cleaned.slice(lastAt + 1).split('(')[0] ?? null;
      deps.push({
        name,
        declared_constraint: null,
        installed_version: version,
        scope: 'transitive',
        package_manager: 'pnpm',
        source_file: sourceFile,
        dependencies: currentDeps,
      });
    }
    currentPkg = null;
    currentDeps = [];
    inPkgDeps = false;
  };

  for (const line of lines) {
    if (/^packages:\s*$/.test(line)) {
      inPackages = true;
      continue;
    }
    if (inPackages && /^[a-zA-Z0-9_-]+:/.test(line)) {
      flushPkg();
      inPackages = false;
      continue;
    }
    if (!inPackages) continue;

    const pkgMatch = line.match(/^\s{2}([^:\s][^:]*):\s*$/);
    if (pkgMatch && pkgMatch[1]) {
      flushPkg();
      currentPkg = pkgMatch[1].trim();
      continue;
    }
    if (currentPkg && /^\s{4}dependencies:\s*$/.test(line)) {
      inPkgDeps = true;
      continue;
    }
    if (currentPkg && inPkgDeps) {
      const depMatch = line.match(/^\s{6}([^:\s]+):\s*(.+)$/);
      if (depMatch && depMatch[1]) {
        currentDeps.push(depMatch[1].replace(/['"]/g, ''));
      } else if (/^\s{4}\S/.test(line)) {
        inPkgDeps = false;
      }
    }
  }
  flushPkg();

  if (deps.length === 0 && content.trim().length > 0 && !content.includes('lockfileVersion')) {
    warnings.push(`Malformed or unrecognized pnpm-lock.yaml in ${sourceFile}`);
  }

  return {
    package_name: null,
    package_manager: 'pnpm',
    source_file: sourceFile,
    dependencies: deps,
    warnings,
  };
}

function parseYarnLock(
  sourceFile: string,
  content: string,
): ParsedManifestResult {
  const deps: ParsedDependency[] = [];
  const warnings: string[] = [];
  const lines = content.split(/\r?\n/);

  let currentHeader: string | null = null;
  let currentVersion: string | null = null;
  let currentDeps: string[] = [];
  let inDeps = false;

  const flush = () => {
    if (!currentHeader) return;
    const firstSpec = currentHeader.split(',')[0]?.trim().replace(/['"]/g, '') ?? '';
    const lastAt = firstSpec.lastIndexOf('@');
    const name = lastAt > 0 ? firstSpec.slice(0, lastAt) : firstSpec;
    const constraint = lastAt > 0 ? firstSpec.slice(lastAt + 1) : null;
    if (name) {
      deps.push({
        name,
        declared_constraint: constraint,
        installed_version: currentVersion,
        scope: 'transitive',
        package_manager: 'yarn',
        source_file: sourceFile,
        dependencies: currentDeps,
      });
    }
    currentHeader = null;
    currentVersion = null;
    currentDeps = [];
    inDeps = false;
  };

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith('#')) {
      if (!line.trim()) flush();
      continue;
    }
    if (/^[^\s].*:\s*$/.test(line)) {
      flush();
      currentHeader = line.trim().slice(0, -1);
      continue;
    }
    if (currentHeader) {
      const verMatch = line.match(/^\s+version\s+["']([^"']+)["']/);
      if (verMatch && verMatch[1]) {
        currentVersion = verMatch[1];
        inDeps = false;
        continue;
      }
      if (/^\s+dependencies:\s*$/.test(line)) {
        inDeps = true;
        continue;
      }
      if (inDeps) {
        const depMatch = line.match(/^\s{4}([^\s"]+)\s+["']?([^"']+)["']?/);
        if (depMatch && depMatch[1]) {
          currentDeps.push(depMatch[1].replace(/['"]/g, ''));
        }
      }
    }
  }
  flush();

  if (deps.length === 0 && content.trim().length > 0) {
    warnings.push(`No lockfile entries parsed from ${sourceFile}`);
  }

  return {
    package_name: null,
    package_manager: 'yarn',
    source_file: sourceFile,
    dependencies: deps,
    warnings,
  };
}

function parseRequirementsTxt(
  sourceFile: string,
  content: string,
): ParsedManifestResult {
  const deps: ParsedDependency[] = [];
  const warnings: string[] = [];
  const lines = content.split(/\r?\n/);

  lines.forEach((rawLine, idx) => {
    const clean = rawLine.split('#')[0]?.trim() ?? '';
    if (!clean || clean.startsWith('-')) return;

    const match = clean.match(/^([A-Za-z0-9._-]+(?:\[[A-Za-z0-9,_-]+\])?)\s*(.*)$/);
    if (!match || !match[1]) {
      warnings.push(`Malformed requirement at line ${idx + 1} in ${sourceFile}`);
      return;
    }
    const name = match[1].replace(/\[.*\]$/, '');
    const spec = (match[2] ?? '').trim();
    const exactMatch = spec.match(/^==\s*([A-Za-z0-9.*+_!-]+)$/);

    deps.push({
      name,
      declared_constraint: spec || null,
      // Only exact == pin gives a deterministic version; ranges stay null
      installed_version: exactMatch && exactMatch[1] ? exactMatch[1] : null,
      scope: 'direct',
      package_manager: 'pip',
      source_file: sourceFile,
    });
  });

  return {
    package_name: null,
    package_manager: 'pip',
    source_file: sourceFile,
    dependencies: deps,
    warnings,
  };
}

function parsePyprojectToml(
  sourceFile: string,
  content: string,
): ParsedManifestResult {
  const deps: ParsedDependency[] = [];
  const warnings: string[] = [];
  let pkgName: string | null = null;

  const nameMatch = content.match(/^\s*name\s*=\s*["']([^"']+)["']/m);
  if (nameMatch && nameMatch[1]) {
    pkgName = nameMatch[1];
  }

  const depsBlockMatch = content.match(/dependencies\s*=\s*\[([\s\S]*?)\]/m);
  if (depsBlockMatch && depsBlockMatch[1]) {
    const entries = depsBlockMatch[1].match(/["']([^"']+)["']/g) ?? [];
    for (const rawEntry of entries) {
      const clean = rawEntry.slice(1, -1).trim();
      const m = clean.match(/^([A-Za-z0-9._-]+)\s*(.*)$/);
      if (m && m[1]) {
        deps.push({
          name: m[1],
          declared_constraint: m[2]?.trim() || null,
          installed_version: null,
          scope: 'direct',
          package_manager: 'pip/pyproject',
          source_file: sourceFile,
        });
      }
    }
  }

  return {
    package_name: pkgName,
    package_manager: 'pip/pyproject',
    source_file: sourceFile,
    dependencies: deps,
    warnings,
  };
}

export function parseWorkspaceManifests(
  fsGateway: ReadOnlyFsGateway,
  ctx: FsContext,
  files: string[],
): ParsedManifestResult[] {
  const results: ParsedManifestResult[] = [];

  for (const relPath of files) {
    const base = path.posix.basename(relPath);
    if (
      base !== 'package.json' &&
      base !== 'package-lock.json' &&
      base !== 'pnpm-lock.yaml' &&
      base !== 'yarn.lock' &&
      base !== 'requirements.txt' &&
      base !== 'pyproject.toml'
    ) {
      continue;
    }

    let content: string;
    try {
      content = fsGateway.readFile(ctx, relPath).content;
    } catch {
      results.push({
        package_name: null,
        package_manager: 'unknown',
        source_file: relPath,
        dependencies: [],
        warnings: [`Could not read ${relPath} through FS Gateway`],
      });
      continue;
    }

    if (base === 'package.json') {
      results.push(parsePackageJson(relPath, content));
    } else if (base === 'package-lock.json') {
      results.push(parsePackageLockJson(relPath, content));
    } else if (base === 'pnpm-lock.yaml') {
      results.push(parsePnpmLockYaml(relPath, content));
    } else if (base === 'yarn.lock') {
      results.push(parseYarnLock(relPath, content));
    } else if (base === 'requirements.txt') {
      results.push(parseRequirementsTxt(relPath, content));
    } else if (base === 'pyproject.toml') {
      results.push(parsePyprojectToml(relPath, content));
    }
  }

  return results;
}
