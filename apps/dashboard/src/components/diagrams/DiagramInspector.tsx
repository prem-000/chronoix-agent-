import React from 'react';
import { Badge } from '@/components/ui';
import type { Diagram } from '@/types/contracts';

export interface DiagramInspectorProps {
  diagram: Diagram;
  selectedNodeId: string | null;
}

export function DiagramInspector({ diagram, selectedNodeId }: DiagramInspectorProps) {
  if (!selectedNodeId) {
    return (
      <div
        data-testid="diagram-inspector-empty"
        style={{
          padding: 'var(--space-3)',
          fontSize: 'var(--text-metadata)',
          color: 'var(--text-secondary)',
          borderTop: '1px solid var(--border-default)',
        }}
      >
        Select a node to inspect its verified evidence, connections, and source lines.
      </div>
    );
  }

  const node = diagram.nodes.find((n) => n.id === selectedNodeId);
  if (!node) return null;

  const connected = diagram.edges.filter(
    (e) => e.source === node.id || e.target === node.id,
  );
  const evStore = new Map(
    (diagram.evidence_store ?? []).map((e) => [e.evidence_id, e]),
  );

  return (
    <div
      data-testid="diagram-inspector"
      style={{
        padding: 'var(--space-3)',
        borderTop: '1px solid var(--border-default)',
        backgroundColor: 'var(--bg-primary)',
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--space-2)',
        fontSize: 'var(--text-supporting)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
        <strong>{node.label}</strong>
        <Badge variant="neutral">{node.node_type}</Badge>
        <Badge variant={node.verification_status === 'Verified' ? 'success' : 'warning'}>
          {node.verification_status ?? 'Unverified'}
        </Badge>
      </div>

      {node.description && (
        <div style={{ color: 'var(--text-secondary)' }}>{node.description}</div>
      )}
      {node.conflict_note && (
        <div style={{ color: 'var(--color-error)' }}>Conflict: {node.conflict_note}</div>
      )}

      <div>
        <strong>Connected ({connected.length}):</strong>{' '}
        {connected.map((e) => `${e.source} -[${e.relationship}]-> ${e.target}`).join(', ') || 'None'}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
        <strong>Evidence Sources ({node.evidence_refs.length}):</strong>
        {node.evidence_refs.length === 0 ? (
          <span style={{ color: 'var(--text-secondary)' }}>No evidence attached</span>
        ) : (
          node.evidence_refs.map((ref) => {
            const full = evStore.get(ref.evidence_id);
            return (
              <div
                key={ref.evidence_id}
                style={{
                  fontSize: 'var(--text-metadata)',
                  padding: '4px 8px',
                  borderRadius: 'var(--radius-sm)',
                  backgroundColor: 'var(--bg-secondary)',
                  border: '1px solid var(--border-default)',
                }}
              >
                <div>
                  {full?.file_path ?? ref.locator ?? ref.evidence_id}
                  {full?.line_start ? `:${full.line_start}-${full.line_end ?? full.line_start}` : ''}
                </div>
                {full?.retrieved_at && (
                  <div style={{ color: 'var(--text-secondary)' }}>
                    Retrieved: {full.retrieved_at}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
