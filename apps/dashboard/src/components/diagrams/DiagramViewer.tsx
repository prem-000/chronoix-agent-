'use client';

import React, { useMemo, useRef, useState } from 'react';
import type { Edge, Node, ReactFlowInstance } from '@xyflow/react';
import { Card } from '@/components/ui';
import {
  buildSanitizedSvg,
  exportDiagramAsPngBlob,
} from '@/lib/diagram-adapters/exportDiagram';
import { layoutDiagramWithElk, type LayoutMode } from '@/lib/diagram-adapters/toElk';
import { toMermaidSource } from '@/lib/diagram-adapters/toMermaid';
import {
  toReactFlowElements,
  type ChronixNodeData,
} from '@/lib/diagram-adapters/toReactFlow';
import type { Diagram } from '@/types/contracts';
import { DiagramInspector } from './DiagramInspector';
import { DiagramOutline } from './DiagramOutline';
import { DiagramToolbar } from './DiagramToolbar';
import { MermaidRenderer } from './MermaidRenderer';
import { ReactFlowRenderer } from './ReactFlowRenderer';

export interface DiagramViewerProps {
  diagram: Diagram;
  stale?: boolean;
  staleReason?: string;
  onSavePositions?: (
    diagramId: string,
    positions: Record<string, { x: number; y: number }>,
  ) => Promise<void>;
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function DiagramViewer({
  diagram: initialDiagram,
  stale = false,
  staleReason,
  onSavePositions,
}: DiagramViewerProps) {
  const [diagram, setDiagram] = useState<Diagram>(initialDiagram);
  const [renderer, setRenderer] = useState<'react_flow' | 'mermaid'>(
    initialDiagram.renderer_preference ?? 'react_flow',
  );
  const [layoutMode, setLayoutMode] = useState<LayoutMode>(
    initialDiagram.layout_mode ?? 'LR',
  );
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [matchIdx, setMatchIdx] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [showMinimap, setShowMinimap] = useState(true);
  const [showOutline, setShowOutline] = useState(false);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());

  const rfInstanceRef = useRef<ReactFlowInstance<Node<ChronixNodeData>, Edge> | null>(null);

  const matchingIds = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    const evStore = new Map(
      (diagram.evidence_store ?? []).map((e) => [e.evidence_id, e]),
    );
    return diagram.nodes
      .filter((n) => {
        if (n.label.toLowerCase().includes(q)) return true;
        if (n.description?.toLowerCase().includes(q)) return true;
        return n.evidence_refs.some((ref) =>
          evStore.get(ref.evidence_id)?.file_path?.toLowerCase().includes(q),
        );
      })
      .map((n) => n.id);
  }, [diagram, searchQuery]);

  const highlightedSet = useMemo(() => new Set(matchingIds), [matchingIds]);

  const { nodes: rfNodes, edges: rfEdges } = useMemo(
    () =>
      toReactFlowElements(diagram, {
        selectedNodeId,
        highlightedIds: highlightedSet,
        collapsedIds,
        onToggleCollapse: (nodeId) => {
          setCollapsedIds((prev) => {
            const next = new Set(prev);
            if (next.has(nodeId)) next.delete(nodeId);
            else next.add(nodeId);
            return next;
          });
        },
      }),
    [diagram, selectedNodeId, highlightedSet, collapsedIds],
  );

  const mermaidSource = useMemo(() => toMermaidSource(diagram), [diagram]);

  const handleLayoutChange = async (mode: LayoutMode) => {
    setLayoutMode(mode);
    const updated = await layoutDiagramWithElk(diagram, mode);
    setDiagram(updated);
  };

  return (
    <Card
      data-testid="diagram-viewer"
      style={{
        padding: 0,
        overflow: 'hidden',
        ...(fullscreen
          ? {
              position: 'fixed',
              inset: '16px',
              zIndex: 60,
              boxShadow: '0 20px 50px rgba(0,0,0,0.2)',
            }
          : {}),
      }}
    >
      {stale && (
        <div
          role="alert"
          style={{
            padding: 'var(--space-2) var(--space-3)',
            backgroundColor: 'var(--color-warning-bg)',
            color: 'var(--color-warning)',
            fontSize: 'var(--text-metadata)',
            borderBottom: '1px solid var(--border-default)',
          }}
        >
          Stale diagram: {staleReason ?? 'Source workspace has changed since generation.'}
        </div>
      )}

      <DiagramToolbar
        title={diagram.title}
        renderer={renderer}
        layoutMode={layoutMode}
        searchQuery={searchQuery}
        matchCount={matchingIds.length}
        fullscreen={fullscreen}
        showMinimap={showMinimap}
        showOutline={showOutline}
        onRendererChange={setRenderer}
        onLayoutChange={(m) => void handleLayoutChange(m)}
        onSearchChange={(q) => {
          setSearchQuery(q);
          setMatchIdx(0);
        }}
        onNextMatch={() => {
          if (matchingIds.length === 0) return;
          const next = matchingIds[matchIdx % matchingIds.length]!;
          setSelectedNodeId(next);
          setMatchIdx((i) => i + 1);
        }}
        onZoomIn={() => void rfInstanceRef.current?.zoomIn()}
        onZoomOut={() => void rfInstanceRef.current?.zoomOut()}
        onFitView={() => void rfInstanceRef.current?.fitView()}
        onResetView={() => void rfInstanceRef.current?.setViewport({ x: 0, y: 0, zoom: 1 })}
        onToggleFullscreen={() => setFullscreen((v) => !v)}
        onToggleMinimap={() => setShowMinimap((v) => !v)}
        onToggleOutline={() => setShowOutline((v) => !v)}
        onExportSvg={() => {
          const svg = buildSanitizedSvg(diagram);
          downloadBlob(
            new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }),
            `${diagram.diagram_id}.svg`,
          );
        }}
        onExportPng={() => {
          void exportDiagramAsPngBlob(diagram, 2).then((blob) => {
            downloadBlob(blob, `${diagram.diagram_id}.png`);
          });
        }}
        onCopySource={() => {
          void navigator.clipboard?.writeText(mermaidSource);
        }}
      />

      {renderer === 'react_flow' ? (
        <ReactFlowRenderer
          nodes={rfNodes}
          edges={rfEdges}
          showMinimap={showMinimap}
          onSelectNode={setSelectedNodeId}
          onInstanceReady={(inst) => {
            rfInstanceRef.current = inst;
          }}
          onNodePositionChange={(nodeId, pos) => {
            setDiagram((prev) => ({
              ...prev,
              nodes: prev.nodes.map((n) =>
                n.id === nodeId
                  ? { ...n, layout: { ...(n.layout ?? { width: 210, height: 72 }), x: pos.x, y: pos.y } }
                  : n,
              ),
            }));
            void onSavePositions?.(diagram.diagram_id, { [nodeId]: pos });
          }}
        />
      ) : (
        <MermaidRenderer source={mermaidSource} />
      )}

      {showOutline && (
        <DiagramOutline
          diagram={diagram}
          selectedNodeId={selectedNodeId}
          onSelectNode={setSelectedNodeId}
        />
      )}

      <DiagramInspector diagram={diagram} selectedNodeId={selectedNodeId} />
    </Card>
  );
}
