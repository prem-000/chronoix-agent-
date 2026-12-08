import type { AgentExecutionRecord } from '../../agents/mastraAdapter.js';
import type { ArchitectureSummary } from '../../intelligence/architectureAnalyzer.js';
import type { DependencyGraph } from '../../intelligence/dependencyGraph.js';
import type {
  Diagram,
  GitHubResearchReport,
  Plan,
  WorkspaceIndex,
} from '../../types/contracts.js';
import {
  SCHEMA_VERSION,
  createId,
  nowRuntimeTimestamp,
} from '../../utils/runtime.js';
import { exportDiagramToMermaid } from '../exporters/mermaidExporter.js';
import { normalizeDiagramGraph, validateDiagramGraph } from '../graph/graphValidator.js';
import { computeElkLayout, type LayoutMode } from '../layout/elkLayout.js';

export type DiagramRequestType =
  | 'architecture'
  | 'dependency'
  | 'research_comparison'
  | 'agent_execution';

export async function generateWorkspaceArchitectureDiagram(input: {
  workspaceId: string;
  workspaceName: string;
  treeHash: string;
  index: WorkspaceIndex;
  conversationId?: string | null;
  layoutMode?: LayoutMode;
  timezone?: string;
}): Promise<Diagram> {
  const ts = nowRuntimeTimestamp(input.timezone).utc;
  const arch = input.index.architecture_summary as unknown as ArchitectureSummary | undefined;
  const evidenceStore: NonNullable<Diagram['evidence_store']> = [];
  const nodes: Diagram['nodes'] = [];
  const edges: Diagram['edges'] = [];
  const groups: NonNullable<Diagram['groups']> = [
    { id: 'grp_app', label: input.workspaceName },
    { id: 'grp_modules', label: 'Key Modules' },
  ];

  const addEvidence = (filePath: string, lineStart?: number, lineEnd?: number, note?: string) => {
    const evId = createId('ev');
    evidenceStore.push({
      evidence_id: evId,
      file_path: filePath,
      ...(lineStart !== undefined ? { line_start: lineStart } : {}),
      ...(lineEnd !== undefined ? { line_end: lineEnd } : {}),
      retrieved_at: ts,
      ...(note ? { note } : {}),
    });
    return { evidence_id: evId, ...(note ? { note } : {}) };
  };

  const rootEv = addEvidence(
    arch?.project_overview?.citations?.[0]?.file_path ?? 'workspace',
    undefined,
    undefined,
    `Workspace ${input.workspaceName} (${input.index.file_count} files)`,
  );

  nodes.push({
    id: 'app_root',
    label: input.workspaceName,
    node_type: 'application',
    group_id: 'grp_app',
    description: `Stack: ${input.index.stack.join(', ') || 'Unknown'}`,
    verification_status: 'Verified',
    evidence_refs: [rootEv],
  });

  // Entrypoints
  for (const [idx, ep] of (arch?.entry_points ?? []).slice(0, 4).entries()) {
    const cit = ep.citations[0];
    if (!cit) continue;
    const ev = addEvidence(cit.file_path, cit.start_line, cit.end_line, ep.claim);
    const id = `entry_${idx}`;
    nodes.push({
      id,
      label: cit.file_path,
      node_type: 'entrypoint',
      group_id: 'grp_app',
      description: ep.claim,
      verification_status: 'Verified',
      evidence_refs: [ev],
    });
    edges.push({
      id: `edge_root_${id}`,
      source: 'app_root',
      target: id,
      relationship: 'contains',
      label: 'entrypoint',
      verification_status: 'Verified',
      evidence_refs: [ev],
    });
  }

  // Important modules
  for (const [idx, mod] of (arch?.important_modules ?? []).slice(0, 6).entries()) {
    const cit = mod.citations[0];
    if (!cit) continue;
    const ev = addEvidence(cit.file_path, cit.start_line, cit.end_line, mod.claim);
    const id = `mod_${idx}`;
    nodes.push({
      id,
      label: cit.file_path,
      node_type: 'module',
      group_id: 'grp_modules',
      description: mod.claim,
      verification_status: 'Verified',
      evidence_refs: [ev],
    });
    edges.push({
      id: `edge_root_${id}`,
      source: 'app_root',
      target: id,
      relationship: 'contains',
      label: 'module',
      verification_status: 'Verified',
      evidence_refs: [ev],
    });
  }

  const rawDiagram: Diagram = {
    schema_version: SCHEMA_VERSION,
    diagram_id: createId('diag'),
    version: 1,
    diagram_type: 'architecture',
    title: `${input.workspaceName} Architecture`,
    conversation_id: input.conversationId ?? null,
    workspace_id: input.workspaceId,
    source_tree_hash: input.treeHash,
    renderer_preference: 'react_flow',
    layout_mode: input.layoutMode ?? 'LR',
    nodes,
    edges,
    groups,
    evidence_store: evidenceStore,
    created_at: ts,
  };

  const normalized = normalizeDiagramGraph(rawDiagram);
  const laidOut = await computeElkLayout(normalized, input.layoutMode ?? 'LR');
  laidOut.mermaid_source = exportDiagramToMermaid(laidOut);

  const check = validateDiagramGraph(laidOut);
  if (!check.valid) {
    throw new Error(`Generated architecture diagram failed validation: ${check.errors.join('; ')}`);
  }
  return laidOut;
}

export async function generateDependencyDiagram(input: {
  workspaceId: string;
  workspaceName: string;
  treeHash: string;
  index: WorkspaceIndex;
  conversationId?: string | null;
  timezone?: string;
}): Promise<Diagram> {
  const ts = nowRuntimeTimestamp(input.timezone).utc;
  const depGraph = input.index.dependency_graph as unknown as DependencyGraph | undefined;
  const evidenceStore: NonNullable<Diagram['evidence_store']> = [];
  const nodes: Diagram['nodes'] = [];
  const edges: Diagram['edges'] = [];

  const evMap = new Map<string, { evidence_id: string; note?: string }>();
  const getEv = (filePath: string) => {
    if (!evMap.has(filePath)) {
      const evId = createId('ev');
      evidenceStore.push({
        evidence_id: evId,
        file_path: filePath,
        retrieved_at: ts,
        note: `Dependency manifest ${filePath}`,
      });
      evMap.set(filePath, { evidence_id: evId, note: filePath });
    }
    return evMap.get(filePath)!;
  };

  const rawNodes = (depGraph?.nodes ?? []).slice(0, 30);
  const keptIds = new Set(rawNodes.map((n) => n.id));

  for (const n of rawNodes) {
    const srcFile = n.source_files[0] ?? 'package.json';
    const ev = getEv(srcFile);
    nodes.push({
      id: n.id,
      label: n.installed_version ? `${n.name}@${n.installed_version}` : n.name,
      node_type: n.scope === 'root' ? 'application' : 'package',
      description: `Scope: ${n.scope}`,
      verification_status: n.resolved || n.scope === 'root' ? 'Verified' : 'Unverified',
      evidence_refs: [ev],
    });
  }

  for (const [idx, e] of (depGraph?.edges ?? []).entries()) {
    if (!keptIds.has(e.from) || !keptIds.has(e.to)) continue;
    const ev = getEv(e.source_file);
    edges.push({
      id: `dep_e_${idx}`,
      source: e.from,
      target: e.to,
      relationship: 'depends_on',
      label: e.relationship,
      verification_status: 'Verified',
      evidence_refs: [ev],
    });
  }

  const rawDiagram: Diagram = {
    schema_version: SCHEMA_VERSION,
    diagram_id: createId('diag'),
    version: 1,
    diagram_type: 'dependency',
    title: `${input.workspaceName} Dependencies`,
    conversation_id: input.conversationId ?? null,
    workspace_id: input.workspaceId,
    source_tree_hash: input.treeHash,
    renderer_preference: 'react_flow',
    layout_mode: 'TREE',
    nodes,
    edges,
    evidence_store: evidenceStore,
    created_at: ts,
  };

  const normalized = normalizeDiagramGraph(rawDiagram);
  const laidOut = await computeElkLayout(normalized, 'TREE');
  laidOut.mermaid_source = exportDiagramToMermaid(laidOut);
  return laidOut;
}

export async function generateResearchDiagram(input: {
  report: GitHubResearchReport;
  conversationId?: string | null;
  timezone?: string;
}): Promise<Diagram> {
  const ts = nowRuntimeTimestamp(input.timezone).utc;
  const evidenceStore: NonNullable<Diagram['evidence_store']> = [];
  const nodes: Diagram['nodes'] = [];
  const edges: Diagram['edges'] = [];

  for (const repo of input.report.repositories.slice(0, 8)) {
    const evId = createId('ev');
    evidenceStore.push({
      evidence_id: evId,
      source_url: repo.html_url,
      retrieved_at: repo.timestamps.retrievedAt,
      note: `GitHub repository ${repo.full_name}`,
    });
    nodes.push({
      id: `repo_${repo.full_name.replace(/[^A-Za-z0-9_]/g, '_')}`,
      label: repo.full_name,
      node_type: 'external_api',
      description: `${repo.freshness.classification} | Stars: ${repo.stars}`,
      verification_status: repo.archived ? 'Conflicting' : 'Verified',
      ...(repo.archived ? { conflict_note: 'Repository is archived' } : {}),
      evidence_refs: [{ evidence_id: evId }],
    });
  }

  const rawDiagram: Diagram = {
    schema_version: SCHEMA_VERSION,
    diagram_id: createId('diag'),
    version: 1,
    diagram_type: 'research_comparison',
    title: `GitHub Research: ${input.report.query.slice(0, 60)}`,
    conversation_id: input.conversationId ?? null,
    report_id: input.report.report_id,
    renderer_preference: 'react_flow',
    layout_mode: 'LR',
    nodes,
    edges,
    evidence_store: evidenceStore,
    created_at: ts,
  };

  const laidOut = await computeElkLayout(normalizeDiagramGraph(rawDiagram), 'LR');
  laidOut.mermaid_source = exportDiagramToMermaid(laidOut);
  return laidOut;
}

export async function generateAgentExecutionDiagram(input: {
  plan: Plan;
  agentRecords: AgentExecutionRecord[];
  conversationId: string;
  timezone?: string;
}): Promise<Diagram> {
  const ts = nowRuntimeTimestamp(input.timezone).utc;
  const evidenceStore: NonNullable<Diagram['evidence_store']> = [];
  const nodes: Diagram['nodes'] = [];
  const edges: Diagram['edges'] = [];

  for (const step of input.plan.steps) {
    const evId = createId('ev');
    evidenceStore.push({
      evidence_id: evId,
      retrieved_at: ts,
      note: `Plan step ${step.index + 1}: ${step.title} (${step.status})`,
    });
    nodes.push({
      id: step.step_id,
      label: `${step.index + 1}. ${step.title}`,
      node_type: step.agent === 'workspace' ? 'agent' : 'module',
      description: `Agent: ${step.agent} | Status: ${step.status}`,
      verification_status: step.status === 'completed' ? 'Verified' : 'Unverified',
      evidence_refs: [{ evidence_id: evId }],
    });
  }

  for (let i = 0; i < input.plan.steps.length - 1; i++) {
    const s = input.plan.steps[i]!;
    const t = input.plan.steps[i + 1]!;
    const evId = evidenceStore[i]!.evidence_id;
    edges.push({
      id: `flow_${i}`,
      source: s.step_id,
      target: t.step_id,
      relationship: 'triggers',
      label: 'next',
      verification_status: 'Verified',
      evidence_refs: [{ evidence_id: evId }],
    });
  }

  const rawDiagram: Diagram = {
    schema_version: SCHEMA_VERSION,
    diagram_id: createId('diag'),
    version: 1,
    diagram_type: 'agent_execution',
    title: `Execution Flow: ${input.plan.goal.slice(0, 60)}`,
    conversation_id: input.conversationId,
    renderer_preference: 'mermaid',
    layout_mode: 'TB',
    nodes,
    edges,
    evidence_store: evidenceStore,
    created_at: ts,
  };

  const laidOut = await computeElkLayout(normalizeDiagramGraph(rawDiagram), 'TB');
  laidOut.mermaid_source = exportDiagramToMermaid(laidOut);
  return laidOut;
}
