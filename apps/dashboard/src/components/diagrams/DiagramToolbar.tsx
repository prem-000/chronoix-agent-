'use client';

import React from 'react';
import { Button } from '@/components/ui';
import type { LayoutMode } from '@/lib/diagram-adapters/toElk';

export interface DiagramToolbarProps {
  title: string;
  renderer: 'react_flow' | 'mermaid';
  layoutMode: LayoutMode;
  searchQuery: string;
  matchCount: number;
  fullscreen: boolean;
  showMinimap: boolean;
  showOutline: boolean;
  onRendererChange: (r: 'react_flow' | 'mermaid') => void;
  onLayoutChange: (mode: LayoutMode) => void;
  onSearchChange: (q: string) => void;
  onNextMatch: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFitView: () => void;
  onResetView: () => void;
  onToggleFullscreen: () => void;
  onToggleMinimap: () => void;
  onToggleOutline: () => void;
  onExportSvg: () => void;
  onExportPng: () => void;
  onCopySource: () => void;
}

export function DiagramToolbar({
  title,
  renderer,
  layoutMode,
  searchQuery,
  matchCount,
  fullscreen,
  showMinimap,
  showOutline,
  onRendererChange,
  onLayoutChange,
  onSearchChange,
  onNextMatch,
  onZoomIn,
  onZoomOut,
  onFitView,
  onResetView,
  onToggleFullscreen,
  onToggleMinimap,
  onToggleOutline,
  onExportSvg,
  onExportPng,
  onCopySource,
}: DiagramToolbarProps) {
  return (
    <div
      data-testid="diagram-toolbar"
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 'var(--space-2)',
        padding: 'var(--space-2) var(--space-3)',
        borderBottom: '1px solid var(--border-default)',
        backgroundColor: 'var(--bg-primary)',
      }}
    >
      <div style={{ fontWeight: 600, fontSize: 'var(--text-supporting)' }}>{title}</div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-1)', alignItems: 'center' }}>
        <Button
          variant={renderer === 'react_flow' ? 'primary' : 'secondary'}
          size="sm"
          onClick={() => onRendererChange('react_flow')}
        >
          Interactive
        </Button>
        <Button
          variant={renderer === 'mermaid' ? 'primary' : 'secondary'}
          size="sm"
          onClick={() => onRendererChange('mermaid')}
        >
          Mermaid
        </Button>

        <select
          aria-label="Layout mode"
          value={layoutMode}
          onChange={(e) => onLayoutChange(e.target.value as LayoutMode)}
          style={{
            padding: '4px 6px',
            borderRadius: 'var(--radius-sm)',
            border: '1px solid var(--border-default)',
            fontSize: 'var(--text-metadata)',
          }}
        >
          <option value="LR">LR</option>
          <option value="TB">TB</option>
          <option value="TREE">Tree</option>
          <option value="LAYERED">Layered</option>
          <option value="HIERARCHICAL">Hierarchical</option>
        </select>

        <input
          type="search"
          aria-label="Search diagram nodes"
          value={searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="Search nodes..."
          style={{
            width: '130px',
            padding: '4px 6px',
            borderRadius: 'var(--radius-sm)',
            border: '1px solid var(--border-default)',
            fontSize: 'var(--text-metadata)',
          }}
        />
        {searchQuery && (
          <Button variant="secondary" size="sm" onClick={onNextMatch}>
            {matchCount} match{matchCount === 1 ? '' : 'es'}
          </Button>
        )}

        {renderer === 'react_flow' && (
          <>
            <Button variant="secondary" size="sm" onClick={onZoomIn} aria-label="Zoom in">
              +
            </Button>
            <Button variant="secondary" size="sm" onClick={onZoomOut} aria-label="Zoom out">
              -
            </Button>
            <Button variant="secondary" size="sm" onClick={onFitView}>
              Fit
            </Button>
            <Button variant="secondary" size="sm" onClick={onResetView}>
              Reset
            </Button>
            <Button variant="secondary" size="sm" onClick={onToggleMinimap}>
              {showMinimap ? 'Hide Map' : 'Map'}
            </Button>
          </>
        )}

        <Button variant="secondary" size="sm" onClick={onToggleOutline}>
          {showOutline ? 'Hide Outline' : 'Outline'}
        </Button>
        <Button variant="secondary" size="sm" onClick={onExportSvg}>
          SVG
        </Button>
        <Button variant="secondary" size="sm" onClick={onExportPng}>
          PNG
        </Button>
        <Button variant="secondary" size="sm" onClick={onCopySource}>
          Copy
        </Button>
        <Button variant="secondary" size="sm" onClick={onToggleFullscreen}>
          {fullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
        </Button>
      </div>
    </div>
  );
}
