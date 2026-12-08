import React from 'react';
import type { Diagram } from '@/types/contracts';

export interface DiagramOutlineProps {
  diagram: Diagram;
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
}

export function DiagramOutline({
  diagram,
  selectedNodeId,
  onSelectNode,
}: DiagramOutlineProps) {
  return (
    <div
      data-testid="diagram-outline"
      aria-label="Diagram text outline"
      style={{
        padding: 'var(--space-3)',
        borderTop: '1px solid var(--border-default)',
        backgroundColor: 'var(--bg-primary)',
        fontSize: 'var(--text-metadata)',
      }}
    >
      <div style={{ fontWeight: 600, marginBottom: 'var(--space-1)' }}>
        Text Outline ({diagram.nodes.length} nodes, {diagram.edges.length} edges)
      </div>
      <ul style={{ margin: 0, paddingLeft: '18px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
        {diagram.nodes.map((n) => (
          <li key={n.id}>
            <button
              type="button"
              onClick={() => onSelectNode(n.id)}
              style={{
                background: 'none',
                border: 'none',
                padding: 0,
                cursor: 'pointer',
                color: n.id === selectedNodeId ? 'var(--color-primary)' : 'var(--text-primary)',
                fontWeight: n.id === selectedNodeId ? 700 : 400,
              }}
            >
              {n.label} ({n.node_type}, {n.verification_status ?? 'Unverified'})
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
