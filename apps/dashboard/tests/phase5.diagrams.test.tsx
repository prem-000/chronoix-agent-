import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DiagramViewer } from '../src/components/diagrams/DiagramViewer';
import { MermaidRenderer } from '../src/components/diagrams/MermaidRenderer';
import { buildSanitizedSvg } from '../src/lib/diagram-adapters/exportDiagram';
import type { Diagram } from '../src/types/contracts';

// Mock @xyflow/react for jsdom unit tests (ResizeObserver-free)
vi.mock('@xyflow/react', () => ({
  ReactFlow: ({ nodes, onNodeClick, children }: any) => (
    <div data-testid="mock-react-flow">
      {nodes.map((n: any) => (
        <button
          key={n.id}
          type="button"
          data-testid={`mock-rf-node-${n.id}`}
          onClick={(e) => onNodeClick?.(e, n)}
        >
          {n.data.label}
        </button>
      ))}
      {children}
    </div>
  ),
  Background: () => <div data-testid="rf-background" />,
  Controls: () => <div data-testid="rf-controls" />,
  MiniMap: () => <div data-testid="rf-minimap" />,
  Handle: () => null,
  Position: { Left: 'left', Right: 'right' },
}));

const MOCK_DIAGRAM: Diagram = {
  schema_version: '1.0.0',
  diagram_id: 'diag_01JE6A1B2C3D4E5F6G7H8J9K0M',
  version: 1,
  diagram_type: 'architecture',
  title: 'Chronix Runtime Diagram',
  mermaid_source: 'flowchart LR\n  app["Web App"] --> api["API Gateway"]',
  nodes: [
    {
      id: 'app',
      label: 'Web App',
      node_type: 'application',
      description: 'Next.js frontend',
      verification_status: 'Verified',
      evidence_refs: [{ evidence_id: 'ev_1' }],
      layout: { x: 0, y: 0, width: 210, height: 72 },
    },
    {
      id: 'api',
      label: 'API Gateway',
      node_type: 'service',
      description: 'Hono local runtime',
      verification_status: 'Verified',
      evidence_refs: [{ evidence_id: 'ev_2' }],
      layout: { x: 260, y: 0, width: 210, height: 72 },
    },
  ],
  edges: [
    {
      id: 'e1',
      source: 'app',
      target: 'api',
      relationship: 'calls',
      label: 'REST + SSE',
      verification_status: 'Verified',
      evidence_refs: [{ evidence_id: 'ev_2' }],
    },
  ],
  evidence_store: [
    {
      evidence_id: 'ev_1',
      file_path: 'apps/dashboard/package.json',
      line_start: 1,
      line_end: 20,
      retrieved_at: '2026-12-03T17:00:00.000Z',
    },
    {
      evidence_id: 'ev_2',
      file_path: 'src/api/server.ts',
      line_start: 1,
      line_end: 50,
      retrieved_at: '2026-12-03T17:00:00.000Z',
    },
  ],
  created_at: '2026-12-03T17:00:00.000Z',
};

describe('Phase 5 — Interactive Diagrams, Mermaid, Inspector & Export UI', () => {
  it('renders DiagramViewer, selects nodes, searches, toggles outline, and inspects evidence', () => {
    render(<DiagramViewer diagram={MOCK_DIAGRAM} stale={true} />);

    expect(screen.getByRole('alert')).toHaveTextContent('Stale diagram');
    expect(screen.getByTestId('diagram-toolbar')).toBeInTheDocument();
    expect(screen.getByTestId('diagram-inspector-empty')).toBeInTheDocument();

    // Select node -> inspector displays evidence and connections
    fireEvent.click(screen.getByTestId('mock-rf-node-api'));
    const inspector = screen.getByTestId('diagram-inspector');
    expect(inspector).toHaveTextContent('API Gateway');
    expect(inspector).toHaveTextContent('src/api/server.ts:1-50');

    // Search nodes
    fireEvent.change(screen.getByLabelText('Search diagram nodes'), {
      target: { value: 'Web' },
    });
    expect(screen.getByText('1 match')).toBeInTheDocument();

    // Toggle outline
    fireEvent.click(screen.getByText('Outline'));
    expect(screen.getByTestId('diagram-outline')).toHaveTextContent('Text Outline (2 nodes, 1 edges)');

    // Toggle fullscreen
    fireEvent.click(screen.getByText('Fullscreen'));
    expect(screen.getByText('Exit Fullscreen')).toBeInTheDocument();
  });

  it('switches to Mermaid renderer and shows source view', () => {
    render(<DiagramViewer diagram={MOCK_DIAGRAM} />);
    fireEvent.click(screen.getByText('Mermaid'));
    expect(screen.getByTestId('mermaid-renderer')).toBeInTheDocument();

    fireEvent.click(screen.getByText('View Source'));
    expect(screen.getByTestId('mermaid-source-view')).toHaveTextContent('flowchart LR');
  });

  it('produces valid sanitized SVG from canonical diagram', () => {
    const svg = buildSanitizedSvg(MOCK_DIAGRAM);
    expect(svg).toContain('<svg ');
    expect(svg).toContain('viewBox=');
    expect(svg).toContain('Web App');
    expect(svg).toContain('API Gateway');
    expect(svg).not.toContain('<script');
  });

  it('renders cleanly across responsive breakpoints (320px to 1536px)', () => {
    for (const width of [320, 480, 768, 1024, 1280, 1536]) {
      Object.defineProperty(window, 'innerWidth', {
        writable: true,
        configurable: true,
        value: width,
      });
      window.dispatchEvent(new Event('resize'));
      const { unmount } = render(<DiagramViewer diagram={MOCK_DIAGRAM} />);
      expect(screen.getByTestId('diagram-viewer')).toBeInTheDocument();
      unmount();
    }
  });

  it('renders MermaidRenderer source toggle safely', () => {
    render(<MermaidRenderer source="flowchart LR\n A --> B" />);
    fireEvent.click(screen.getByText('View Source'));
    expect(screen.getByTestId('mermaid-source-view')).toBeInTheDocument();
  });
});
