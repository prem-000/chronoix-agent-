import type { Diagram } from '../../types/contracts.js';

export const SUPPORTED_NODE_TYPES = new Set([
  'application',
  'module',
  'service',
  'package',
  'database',
  'datastore',
  'entrypoint',
  'agent',
  'tool',
  'external_api',
  'external',
  'group',
]);

export interface GraphValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export function validateDiagramGraph(
  diagram: Diagram,
  limits: { maxNodes?: number; maxEdges?: number } = {},
): GraphValidationResult {
  const maxNodes = limits.maxNodes ?? 250;
  const maxEdges = limits.maxEdges ?? 500;
  const errors: string[] = [];
  const warnings: string[] = [];

  if (diagram.nodes.length > maxNodes) {
    errors.push(`Diagram exceeds maximum node limit (${diagram.nodes.length} > ${maxNodes})`);
  }
  if (diagram.edges.length > maxEdges) {
    errors.push(`Diagram exceeds maximum edge limit (${diagram.edges.length} > ${maxEdges})`);
  }

  const nodeIds = new Set<string>();
  for (const node of diagram.nodes) {
    if (nodeIds.has(node.id)) {
      errors.push(`Duplicate node ID: ${node.id}`);
    }
    nodeIds.add(node.id);

    if (!SUPPORTED_NODE_TYPES.has(node.node_type)) {
      errors.push(`Unsupported node type "${node.node_type}" on node ${node.id}`);
    }
  }

  const evidenceMap = new Map<
    string,
    NonNullable<Diagram['evidence_store']>[number]
  >();
  for (const ev of diagram.evidence_store ?? []) {
    if (ev.line_start !== undefined && ev.line_start < 1) {
      errors.push(`Invalid line_start (${ev.line_start}) on evidence ${ev.evidence_id}`);
    }
    if (
      ev.line_start !== undefined &&
      ev.line_end !== undefined &&
      ev.line_end < ev.line_start
    ) {
      errors.push(
        `Invalid line range (${ev.line_start}-${ev.line_end}) on evidence ${ev.evidence_id}`,
      );
    }
    evidenceMap.set(ev.evidence_id, ev);
  }

  for (const node of diagram.nodes) {
    if (node.parent_id && !nodeIds.has(node.parent_id)) {
      errors.push(`Node ${node.id} references missing parent_id ${node.parent_id}`);
    }
    for (const ref of node.evidence_refs) {
      if ((diagram.evidence_store?.length ?? 0) > 0 && !evidenceMap.has(ref.evidence_id)) {
        errors.push(
          `Node ${node.id} references missing evidence_id ${ref.evidence_id}`,
        );
      }
    }
    if (node.verification_status === 'Verified' && node.evidence_refs.length === 0) {
      errors.push(
        `Node ${node.id} is marked Verified without any supporting evidence_refs`,
      );
    }
    if (node.verification_status === 'Conflicting' && !node.conflict_note) {
      warnings.push(`Node ${node.id} has Conflicting status without conflict_note`);
    }
  }

  const edgeIds = new Set<string>();
  for (const edge of diagram.edges) {
    if (edgeIds.has(edge.id)) {
      errors.push(`Duplicate edge ID: ${edge.id}`);
    }
    edgeIds.add(edge.id);

    if (!nodeIds.has(edge.source)) {
      errors.push(`Edge ${edge.id} references missing source node ${edge.source}`);
    }
    if (!nodeIds.has(edge.target)) {
      errors.push(`Edge ${edge.id} references missing target node ${edge.target}`);
    }
    for (const ref of edge.evidence_refs) {
      if ((diagram.evidence_store?.length ?? 0) > 0 && !evidenceMap.has(ref.evidence_id)) {
        errors.push(
          `Edge ${edge.id} references missing evidence_id ${ref.evidence_id}`,
        );
      }
    }
    if (edge.verification_status === 'Verified' && edge.evidence_refs.length === 0) {
      errors.push(
        `Edge ${edge.id} is marked Verified without any supporting evidence_refs`,
      );
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

export function normalizeDiagramGraph(diagram: Diagram): Diagram {
  const seenEdges = new Set<string>();
  const dedupedEdges = diagram.edges.filter((e) => {
    const key = `${e.source}->${e.target}:${e.relationship}`;
    if (seenEdges.has(key)) return false;
    seenEdges.add(key);
    return true;
  });

  return {
    ...diagram,
    nodes: [...diagram.nodes].sort((a, b) => a.id.localeCompare(b.id)),
    edges: [...dedupedEdges].sort((a, b) => a.id.localeCompare(b.id)),
    ...(diagram.groups
      ? { groups: [...diagram.groups].sort((a, b) => a.id.localeCompare(b.id)) }
      : {}),
  };
}
