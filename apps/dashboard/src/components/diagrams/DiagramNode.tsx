'use client';

import React from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { Badge, type BadgeVariant } from '@/components/ui';
import type { ChronixNodeData } from '@/lib/diagram-adapters/toReactFlow';

function statusBadge(status: string): { variant: BadgeVariant; symbol: string } {
  switch (status) {
    case 'Verified':
      return { variant: 'success', symbol: '✓' };
    case 'Inferred':
      return { variant: 'info', symbol: '~' };
    case 'Conflicting':
      return { variant: 'error', symbol: '!' };
    case 'Unavailable':
      return { variant: 'warning', symbol: '?' };
    default:
      return { variant: 'neutral', symbol: '○' };
  }
}

export function DiagramNode({
  id,
  data,
  selected,
}: NodeProps<Node<ChronixNodeData>>) {
  const { variant, symbol } = statusBadge(data.verificationStatus);

  return (
    <div
      data-testid={`rf-node-${id}`}
      style={{
        minWidth: '190px',
        maxWidth: '240px',
        padding: 'var(--space-2) var(--space-3)',
        borderRadius: 'var(--radius-md)',
        backgroundColor: data.highlighted ? 'var(--color-info-bg)' : 'var(--bg-primary)',
        border: selected
          ? '2px solid var(--color-primary)'
          : data.highlighted
            ? '2px solid var(--color-warning)'
            : '1px solid var(--border-default)',
        display: 'flex',
        flexDirection: 'column',
        gap: '4px',
        fontSize: 'var(--text-supporting)',
      }}
    >
      <Handle type="target" position={Position.Left} />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '4px' }}>
        <Badge variant="neutral">{data.nodeType}</Badge>
        <Badge variant={variant}>
          {symbol} {data.verificationStatus}
        </Badge>
      </div>
      <div style={{ fontWeight: 600, color: 'var(--text-primary)', wordBreak: 'break-word' }}>
        {data.label}
      </div>
      {data.description && (
        <div
          style={{
            fontSize: 'var(--text-metadata)',
            color: 'var(--text-secondary)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {data.description}
        </div>
      )}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '2px' }}>
        <span style={{ fontSize: 'var(--text-metadata)', color: 'var(--text-secondary)' }}>
          Evidence: {data.evidenceCount}
        </span>
        {data.hasChildren && data.onToggleCollapse && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              data.onToggleCollapse?.(id);
            }}
            style={{
              fontSize: 'var(--text-metadata)',
              border: '1px solid var(--border-default)',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--bg-secondary)',
              cursor: 'pointer',
              padding: '1px 6px',
            }}
          >
            {data.collapsed ? 'Expand' : 'Collapse'}
          </button>
        )}
      </div>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}
