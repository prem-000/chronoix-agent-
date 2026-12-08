import ELK from 'elkjs/lib/elk.bundled.js';
import type { Diagram } from '../../types/contracts.js';

export type LayoutMode = 'TB' | 'LR' | 'TREE' | 'LAYERED' | 'HIERARCHICAL';

interface ElkNodeInput {
  id: string;
  width: number;
  height: number;
}

export async function computeElkLayout(
  diagram: Diagram,
  mode: LayoutMode = diagram.layout_mode ?? 'LR',
): Promise<Diagram> {
  if (diagram.nodes.length === 0) {
    return { ...diagram, layout_mode: mode };
  }

  const ELKCtor = (ELK as unknown as { default?: typeof ELK }).default ?? ELK;
  const elk = new (ELKCtor as unknown as new () => {
    layout(graph: unknown): Promise<{
      children?: Array<{ id: string; x?: number; y?: number; width?: number; height?: number }>;
    }>;
  })();

  const algorithm = mode === 'TREE' ? 'mrtree' : 'layered';
  const direction = mode === 'TB' || mode === 'TREE' ? 'DOWN' : 'RIGHT';

  const children: ElkNodeInput[] = diagram.nodes.map((n) => ({
    id: n.id,
    width: n.layout?.width ?? 210,
    height: n.layout?.height ?? 72,
  }));

  const nodeIdSet = new Set(diagram.nodes.map((n) => n.id));
  const edges = diagram.edges
    .filter((e) => nodeIdSet.has(e.source) && nodeIdSet.has(e.target))
    .map((e) => ({
      id: e.id,
      sources: [e.source],
      targets: [e.target],
    }));

  const elkGraph = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': algorithm,
      'elk.direction': direction,
      'elk.spacing.nodeNode': '40',
      'elk.layered.spacing.nodeNodeBetweenLayers': '70',
    },
    children,
    edges,
  };

  const laidOut = await elk.layout(elkGraph);
  const coordMap = new Map(
    (laidOut.children ?? []).map((c) => [
      c.id,
      {
        x: Math.round(c.x ?? 0),
        y: Math.round(c.y ?? 0),
        width: Math.round(c.width ?? 210),
        height: Math.round(c.height ?? 72),
      },
    ]),
  );

  return {
    ...diagram,
    layout_mode: mode,
    renderer_hints: {
      ...diagram.renderer_hints,
      direction: direction === 'DOWN' ? 'TB' : 'LR',
      algorithm,
    },
    nodes: diagram.nodes.map((n) => ({
      ...n,
      layout: coordMap.get(n.id) ?? n.layout ?? { x: 0, y: 0, width: 210, height: 72 },
    })),
  };
}
