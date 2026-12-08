'use client';

import React, { useEffect, useState } from 'react';
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  type Edge,
  type Node,
  type ReactFlowInstance,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { ChronixNodeData } from '@/lib/diagram-adapters/toReactFlow';
import { DiagramNode } from './DiagramNode';

const nodeTypes = {
  chronixNode: DiagramNode,
};

export interface ReactFlowRendererProps {
  nodes: Node<ChronixNodeData>[];
  edges: Edge[];
  showMinimap: boolean;
  onSelectNode: (nodeId: string | null) => void;
  onNodePositionChange?: (nodeId: string, pos: { x: number; y: number }) => void;
  onInstanceReady?: (instance: ReactFlowInstance<Node<ChronixNodeData>, Edge>) => void;
}

export function ReactFlowRenderer({
  nodes: initialNodes,
  edges,
  showMinimap,
  onSelectNode,
  onNodePositionChange,
  onInstanceReady,
}: ReactFlowRendererProps) {
  const [nodes, setNodes] = useState(initialNodes);

  useEffect(() => {
    setNodes(initialNodes);
  }, [initialNodes]);

  return (
    <div
      data-testid="react-flow-renderer"
      style={{ width: '100%', height: '420px', backgroundColor: 'var(--bg-secondary)' }}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView
        onInit={(inst) => onInstanceReady?.(inst)}
        onNodeClick={(_evt, node) => onSelectNode(node.id)}
        onPaneClick={() => onSelectNode(null)}
        onNodeDragStop={(_evt, node) => {
          onNodePositionChange?.(node.id, node.position);
        }}
      >
        <Background />
        <Controls />
        {showMinimap && <MiniMap />}
      </ReactFlow>
    </div>
  );
}
