import type { DependencyScope, ParsedManifestResult } from './manifestParser.js';

export interface DependencyNode {
  id: string;
  name: string;
  installed_version: string | null;
  declared_constraint: string | null;
  scope: DependencyScope | 'root';
  package_manager: string;
  source_files: string[];
  resolved: boolean;
}

export interface DependencyEdge {
  from: string;
  to: string;
  relationship: DependencyScope;
  source_file: string;
}

export interface UnresolvedDependency {
  name: string;
  referenced_by: string;
  source_file: string;
}

export interface DuplicatePackage {
  name: string;
  versions: string[];
}

export interface DependencyGraph {
  root_id: string;
  nodes: DependencyNode[];
  edges: DependencyEdge[];
  unresolved: UnresolvedDependency[];
  cycles: string[][];
  duplicates: DuplicatePackage[];
}

function makeNodeId(name: string, version: string | null): string {
  return version ? `${name}@${version}` : name;
}

export function buildDependencyGraph(
  manifests: ParsedManifestResult[],
  workspaceName = 'workspace',
): DependencyGraph {
  const rootName =
    manifests.find((m) => m.package_name)?.package_name ?? workspaceName;
  const rootId = `root:${rootName}`;

  const nodeMap = new Map<string, DependencyNode>();
  nodeMap.set(rootId, {
    id: rootId,
    name: rootName,
    installed_version: null,
    declared_constraint: null,
    scope: 'root',
    package_manager: manifests[0]?.package_manager ?? 'unknown',
    source_files: manifests.map((m) => m.source_file),
    resolved: true,
  });

  // Track versions per package name for duplicate detection & edge resolution
  const versionsByName = new Map<string, Set<string>>();
  const primaryIdByName = new Map<string, string>();
  const edges: DependencyEdge[] = [];
  const edgeKeys = new Set<string>();

  const addEdge = (
    from: string,
    to: string,
    relationship: DependencyScope,
    sourceFile: string,
  ) => {
    const key = `${from}->${to}:${relationship}`;
    if (!edgeKeys.has(key)) {
      edgeKeys.add(key);
      edges.push({ from, to, relationship, source_file: sourceFile });
    }
  };

  // First pass: register all lockfile (resolved) nodes, then manifest (declared) nodes
  const lockfileResults = manifests.filter((m) =>
    m.source_file.endsWith('-lock.json') ||
    m.source_file.endsWith('-lock.yaml') ||
    m.source_file.endsWith('.lock'),
  );
  const manifestResults = manifests.filter((m) => !lockfileResults.includes(m));

  for (const res of lockfileResults) {
    for (const dep of res.dependencies) {
      const id = makeNodeId(dep.name, dep.installed_version);
      if (dep.installed_version) {
        const set = versionsByName.get(dep.name) ?? new Set<string>();
        set.add(dep.installed_version);
        versionsByName.set(dep.name, set);
      }

      const existing = nodeMap.get(id);
      if (!existing) {
        nodeMap.set(id, {
          id,
          name: dep.name,
          installed_version: dep.installed_version,
          declared_constraint: dep.declared_constraint,
          scope: dep.scope,
          package_manager: dep.package_manager,
          source_files: [dep.source_file],
          resolved: dep.installed_version !== null,
        });
      } else if (!existing.source_files.includes(dep.source_file)) {
        existing.source_files.push(dep.source_file);
      }

      if (!primaryIdByName.has(dep.name)) {
        primaryIdByName.set(dep.name, id);
      }
      if (dep.scope === 'direct' || dep.scope === 'dev') {
        addEdge(rootId, id, dep.scope, dep.source_file);
      }
    }
  }

  for (const res of manifestResults) {
    for (const dep of res.dependencies) {
      const existingId = primaryIdByName.get(dep.name);
      const id = existingId ?? makeNodeId(dep.name, dep.installed_version);
      const existing = nodeMap.get(id);

      if (!existing) {
        nodeMap.set(id, {
          id,
          name: dep.name,
          installed_version: dep.installed_version,
          declared_constraint: dep.declared_constraint,
          scope: dep.scope,
          package_manager: dep.package_manager,
          source_files: [dep.source_file],
          resolved: dep.installed_version !== null,
        });
        primaryIdByName.set(dep.name, id);
      } else {
        if (!existing.declared_constraint && dep.declared_constraint) {
          existing.declared_constraint = dep.declared_constraint;
        }
        if (dep.scope === 'direct' || dep.scope === 'dev') {
          existing.scope = dep.scope;
        }
        if (!existing.source_files.includes(dep.source_file)) {
          existing.source_files.push(dep.source_file);
        }
      }

      addEdge(rootId, id, dep.scope, dep.source_file);
    }
  }

  // Second pass: transitive edges & unresolved references
  const unresolved: UnresolvedDependency[] = [];
  for (const res of lockfileResults) {
    for (const dep of res.dependencies) {
      if (!dep.dependencies || dep.dependencies.length === 0) continue;
      const fromId = makeNodeId(dep.name, dep.installed_version);
      for (const childName of dep.dependencies) {
        const targetId = primaryIdByName.get(childName);
        if (targetId) {
          addEdge(fromId, targetId, 'transitive', dep.source_file);
        } else {
          unresolved.push({
            name: childName,
            referenced_by: fromId,
            source_file: dep.source_file,
          });
        }
      }
    }
  }

  // Also flag declared manifest deps with no lockfile resolution when a lockfile exists
  if (lockfileResults.length > 0) {
    for (const node of nodeMap.values()) {
      if (node.scope !== 'root' && !node.resolved) {
        unresolved.push({
          name: node.name,
          referenced_by: rootId,
          source_file: node.source_files[0] ?? 'unknown',
        });
      }
    }
  }

  // Detect cycles using DFS
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    const list = adj.get(e.from) ?? [];
    list.push(e.to);
    adj.set(e.from, list);
  }

  const cycles: string[][] = [];
  const state = new Map<string, 'visiting' | 'visited'>();
  const stack: string[] = [];

  const dfs = (nodeId: string) => {
    state.set(nodeId, 'visiting');
    stack.push(nodeId);
    for (const next of adj.get(nodeId) ?? []) {
      const s = state.get(next);
      if (s === 'visiting') {
        const idx = stack.indexOf(next);
        if (idx !== -1 && cycles.length < 25) {
          cycles.push([...stack.slice(idx), next]);
        }
      } else if (!s) {
        dfs(next);
      }
    }
    stack.pop();
    state.set(nodeId, 'visited');
  };

  for (const id of nodeMap.keys()) {
    if (!state.has(id)) {
      dfs(id);
    }
  }

  const duplicates: DuplicatePackage[] = [];
  for (const [name, versions] of versionsByName.entries()) {
    if (versions.size > 1) {
      duplicates.push({ name, versions: Array.from(versions).sort() });
    }
  }
  duplicates.sort((a, b) => a.name.localeCompare(b.name));

  return {
    root_id: rootId,
    nodes: Array.from(nodeMap.values()).sort((a, b) => a.id.localeCompare(b.id)),
    edges,
    unresolved,
    cycles,
    duplicates,
  };
}
