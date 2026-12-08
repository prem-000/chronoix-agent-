import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChronixRuntime } from '../src/api/server.js';
import { exportDiagramToSvg } from '../src/diagrams/exporters/svgExporter.js';
import {
  normalizeDiagramGraph,
  validateDiagramGraph,
} from '../src/diagrams/graph/graphValidator.js';
import { computeElkLayout } from '../src/diagrams/layout/elkLayout.js';
import { bootstrapRuntime } from '../src/index.js';
import type { Diagram } from '../src/types/contracts.js';

function makeValidDiagram(): Diagram {
  return {
    schema_version: '1.0.0',
    diagram_id: 'diag_01JE6A1B2C3D4E5F6G7H8J9K0M',
    version: 1,
    diagram_type: 'architecture',
    title: 'Sample Architecture',
    nodes: [
      {
        id: 'app',
        label: 'Web App',
        node_type: 'application',
        verification_status: 'Verified',
        evidence_refs: [{ evidence_id: 'ev_01JE6A1B2C3D4E5F6G7H8J9K0A' }],
      },
      {
        id: 'api',
        label: 'API Service',
        node_type: 'service',
        verification_status: 'Verified',
        evidence_refs: [{ evidence_id: 'ev_01JE6A1B2C3D4E5F6G7H8J9K0B' }],
      },
    ],
    edges: [
      {
        id: 'e1',
        source: 'app',
        target: 'api',
        relationship: 'calls',
        label: 'REST',
        verification_status: 'Verified',
        evidence_refs: [{ evidence_id: 'ev_01JE6A1B2C3D4E5F6G7H8J9K0B' }],
      },
    ],
    evidence_store: [
      {
        evidence_id: 'ev_01JE6A1B2C3D4E5F6G7H8J9K0A',
        file_path: 'apps/web/package.json',
        line_start: 1,
        line_end: 15,
        retrieved_at: '2026-12-03T17:00:00.000Z',
      },
      {
        evidence_id: 'ev_01JE6A1B2C3D4E5F6G7H8J9K0B',
        file_path: 'src/api/server.ts',
        line_start: 10,
        line_end: 45,
        retrieved_at: '2026-12-03T17:00:00.000Z',
      },
    ],
    created_at: '2026-12-03T17:00:00.000Z',
  };
}

describe('Phase 5 — Interactive Diagrams, Evidence Graph, ELK & SVG Export', () => {
  let tmpRoot: string;
  let workspaceDir: string;
  let runtime: ChronixRuntime;
  const sessionToken = 'phase5-test-token-1234567890';

  const authHeaders = (extra: Record<string, string> = {}) => ({
    Authorization: `Bearer ${sessionToken}`,
    ...extra,
  });

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chronix-p5-test-'));
    workspaceDir = path.join(tmpRoot, 'project');
    fs.mkdirSync(path.join(workspaceDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(workspaceDir, 'package.json'),
      JSON.stringify({
        name: 'diagram-demo',
        main: 'src/index.ts',
        dependencies: { hono: '^4.6.0' },
        devDependencies: { typescript: '^5.7.0' },
      }),
    );
    fs.writeFileSync(
      path.join(workspaceDir, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { strict: true } }),
    );
    fs.writeFileSync(
      path.join(workspaceDir, 'src', 'index.ts'),
      'export const app = "demo";\n',
    );

    runtime = bootstrapRuntime({
      dataDir: path.join(tmpRoot, 'data'),
      dbPath: path.join(tmpRoot, 'data', 'chronix.db'),
      sessionSecret: sessionToken,
    });
  });

  afterEach(() => {
    runtime.store.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('validates canonical graph rules: rejects missing evidence, invalid edge, duplicate IDs, bad line range, and unsupported node type', () => {
    const valid = makeValidDiagram();
    expect(validateDiagramGraph(valid).valid).toBe(true);

    // Missing evidence ref
    const missingEv = makeValidDiagram();
    missingEv.nodes[0]!.evidence_refs = [{ evidence_id: 'ev_DOES_NOT_EXIST' }];
    expect(validateDiagramGraph(missingEv).valid).toBe(false);

    // Invalid edge endpoint
    const badEdge = makeValidDiagram();
    badEdge.edges[0]!.target = 'nonexistent_node';
    expect(validateDiagramGraph(badEdge).valid).toBe(false);

    // Duplicate node IDs
    const dupNodes = makeValidDiagram();
    dupNodes.nodes.push({ ...dupNodes.nodes[0]! });
    expect(validateDiagramGraph(dupNodes).valid).toBe(false);

    // Invalid line range (start > end)
    const badLines = makeValidDiagram();
    badLines.evidence_store![0]!.line_start = 50;
    badLines.evidence_store![0]!.line_end = 10;
    expect(validateDiagramGraph(badLines).valid).toBe(false);

    // Unsupported node type
    const badType = makeValidDiagram();
    (badType.nodes[0]! as { node_type: string }).node_type = 'unsupported_type';
    expect(validateDiagramGraph(badType).valid).toBe(false);

    // Verified node without evidence_refs
    const ungrounded = makeValidDiagram();
    ungrounded.nodes[0]!.evidence_refs = [];
    expect(validateDiagramGraph(ungrounded).valid).toBe(false);

    // Normalization deduplicates edges and sorts deterministically
    const withDupEdge = makeValidDiagram();
    withDupEdge.edges.push({ ...withDupEdge.edges[0]!, id: 'e2' });
    const normalized = normalizeDiagramGraph(withDupEdge);
    expect(normalized.edges).toHaveLength(1);
  });

  it('computes deterministic ELK layouts and exports valid sanitized SVG', async () => {
    const base = makeValidDiagram();
    for (const mode of ['LR', 'TB', 'TREE'] as const) {
      const laidOut = await computeElkLayout(base, mode);
      expect(laidOut.nodes.every((n) => n.layout && typeof n.layout.x === 'number')).toBe(true);
      const svg = exportDiagramToSvg(laidOut);
      expect(svg).toContain('<svg ');
      expect(svg).toContain('viewBox=');
      expect(svg).toContain('preserveAspectRatio="xMidYMid meet"');
      expect(svg).toContain('Web App');
      expect(svg).toContain('API Service');
      expect(svg).not.toContain('<script');
    }
  });

  it('benchmarks ELK layout and SVG export on a 60-node graph within practical bounds', async () => {
    const nodes: Diagram['nodes'] = [];
    const edges: Diagram['edges'] = [];
    const evidence_store: NonNullable<Diagram['evidence_store']> = [
      {
        evidence_id: 'ev_01JE6A1B2C3D4E5F6G7H8J9K0A',
        file_path: 'src/index.ts',
        retrieved_at: '2026-12-03T17:00:00.000Z',
      },
    ];
    for (let i = 0; i < 60; i++) {
      nodes.push({
        id: `n_${i}`,
        label: `Module ${i}`,
        node_type: 'module',
        verification_status: 'Verified',
        evidence_refs: [{ evidence_id: 'ev_01JE6A1B2C3D4E5F6G7H8J9K0A' }],
      });
      if (i > 0) {
        edges.push({
          id: `e_${i}`,
          source: `n_${Math.floor((i - 1) / 2)}`,
          target: `n_${i}`,
          relationship: 'imports',
          verification_status: 'Verified',
          evidence_refs: [{ evidence_id: 'ev_01JE6A1B2C3D4E5F6G7H8J9K0A' }],
        });
      }
    }

    const large: Diagram = {
      schema_version: '1.0.0',
      diagram_id: 'diag_01JE6A1B2C3D4E5F6G7H8J9K0Z',
      version: 1,
      diagram_type: 'architecture',
      title: 'Large Graph',
      nodes,
      edges,
      evidence_store,
      created_at: '2026-12-03T17:00:00.000Z',
    };

    const start = Date.now();
    const laidOut = await computeElkLayout(large, 'LR');
    const svg = exportDiagramToSvg(laidOut);
    const elapsedMs = Date.now() - start;

    expect(laidOut.nodes).toHaveLength(60);
    expect(svg.length).toBeGreaterThan(1000);
    expect(elapsedMs).toBeLessThan(5000);
  });

  it('persists diagrams, separates visual positions, detects staleness, and exports SVG via API', async () => {
    const wsRes = await runtime.app.request('/v1/workspaces', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ path: workspaceDir, name: 'diagram-demo' }),
    });
    const wsId = ((await wsRes.json()) as { workspace: { id: string } }).workspace.id;

    // Generate workspace architecture diagram via API
    const diagRes = await runtime.app.request(`/v1/workspaces/${wsId}/diagram?type=architecture`, {
      headers: authHeaders(),
    });
    expect(diagRes.status).toBe(200);
    const { diagram, stale } = (await diagRes.json()) as { diagram: Diagram; stale: boolean };
    expect(stale).toBe(false);
    expect(diagram.nodes.length).toBeGreaterThan(0);
    expect(diagram.mermaid_source).toContain('flowchart');

    // Update visual positions separately from engineering facts
    const posRes = await runtime.app.request(`/v1/diagrams/${diagram.diagram_id}/positions`, {
      method: 'PATCH',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        positions: { app_root: { x: 123, y: 456 } },
        renderer_preference: 'mermaid',
      }),
    });
    expect(posRes.status).toBe(200);
    const posBody = (await posRes.json()) as {
      visual_positions: Record<string, { x: number; y: number }>;
    };
    expect(posBody.visual_positions.app_root).toEqual({ x: 123, y: 456 });

    // Export SVG endpoint
    const svgRes = await runtime.app.request(`/v1/diagrams/${diagram.diagram_id}/export/svg`, {
      headers: authHeaders(),
    });
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get('content-type')).toContain('image/svg+xml');
    const svgText = await svgRes.text();
    expect(svgText).toContain('<svg ');

    // Simulate underlying workspace change -> diagram must be flagged stale
    fs.writeFileSync(path.join(workspaceDir, 'src', 'extra.ts'), 'export const x = 1;\n');
    const staleRes = await runtime.app.request(`/v1/diagrams/${diagram.diagram_id}`, {
      headers: authHeaders(),
    });
    expect(staleRes.status).toBe(200);
    const staleBody = (await staleRes.json()) as { stale: boolean; stale_reason?: string };
    expect(staleBody.stale).toBe(true);
    expect(staleBody.stale_reason).toContain('changed');
  });
});
