import type { Edge, Node } from '@xyflow/react';
import type { Diagram } from '@/types/contracts';

export interface ChronixNodeData extends Record<string, unknown> {
  label: string;
  nodeType: string;
  description?: string;
  verificationStatus: string;
  evidenceCount: number;
  highlighted?: boolean;
  hasChildren?: boolean;
  collapsed?: boolean;
  onToggleCollapse?: (nodeId: string) => void;
}

export function toReactFlowElements(
  diagram: Diagram,
  options: {
    selectedNodeId?: string | null;
    highlightedIds?: Set<string>;
    collapsedIds?: Set<string>;
    onToggleCollapse?: (nodeId: string) => void;
  } = {},
): { nodes: Node<ChronixNodeData>[]; edges: Edge[] } {
  const { selectedNodeId, highlightedIds, collapsedIds, onToggleCollapse } = options;

  // Determine hidden descendants when a parent node is collapsed
  const childrenByParent = new Map<string, string[]>();
  for (const e of diagram.edges) {
    if (e.relationship === 'contains' || e.relationship === 'depends_on') {
      const list = childrenByParent.get(e.source) ?? [];
      list.push(e.target);
      childrenByParent.set(e.source, list);
    }
  }

  const hiddenIds = new Set<string>();
  const hideDescendants = (parentId: string) => {
    for (const childId of childrenByParent.get(parentId) ?? []) {
      if (!hiddenIds.has(childId)) {
        hiddenIds.add(childId);
        hideDescendants(childId);
      }
    }
  };
  for (const cid of collapsedIds ?? []) {
    hideDescendants(cid);
  }

  const visibleNodes = diagram.nodes.filter((n) => !hiddenIds.has(n.id));
  const visibleSet = new Set(visibleNodes.map((n) => n.id));

  const nodes: Node<ChronixNodeData>[] = visibleNodes.map((n, idx) => ({
    id: n.id,
    type: 'chronixNode',
    position: {
      x: n.layout?.x ?? (idx % 4) * 240,
      y: n.layout?.y ?? Math.floor(idx / 4) * 120,
    },
    selected: n.id === selectedNodeId,
    data: {
      label: n.label,
      nodeType: n.node_type,
      ...(n.description ? { description: n.description } : {}),
      verificationStatus: n.verification_status ?? 'Unverified',
      evidenceCount: n.evidence_refs.length,
      highlighted: highlightedIds?.has(n.id) ?? false,
      hasChildren: (childrenByParent.get(n.id)?.length ?? 0) > 0,
      collapsed: collapsedIds?.has(n.id) ?? false,
      ...(onToggleCollapse ? { onToggleCollapse } : {}),
    },
  }));

  const edges: Edge[] = diagram.edges
    .filter((e) => visibleSet.has(e.source) && visibleSet.has(e.target))
    .map((e) => {
      const isConnected =
        selectedNodeId != null &&
        (e.source === selectedNodeId || e.target === selectedNodeId);
      return {
        id: e.id,
        source: e.source,
        target: e.target,
        label: e.label ?? e.relationship,
        animated: isConnected,
        style: {
          stroke: isConnected ? '#2563EB' : '#6B7280',
          strokeWidth: isConnected ? 2.5 : 1.5,
          ...(e.verification_status === 'Inferred' ? { strokeDasharray: '5 4' } : {}),
        },
      };
    });

  return { nodes, edges };
}
