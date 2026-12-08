import ELK from 'elkjs/lib/elk.bundled.js';
import type { Diagram } from '@/types/contracts';

export type LayoutMode = 'TB' | 'LR' | 'TREE' | 'LAYERED' | 'HIERARCHICAL';

export async function layoutDiagramWithElk(
  diagram: Diagram,
  mode: LayoutMode,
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
  const nodeIds = new Set(diagram.nodes.map((n) => n.id));

  const laidOut = await elk.layout({
    id: 'root',
    layoutOptions: {
      'elk.algorithm': algorithm,
      'elk.direction': direction,
      'elk.spacing.nodeNode': '40',
      'elk.layered.spacing.nodeNodeBetweenLayers': '70',
    },
    children: diagram.nodes.map((n) => ({
      id: n.id,
      width: n.layout?.width ?? 210,
      height: n.layout?.height ?? 72,
    })),
    edges: diagram.edges
      .filter((e) => nodeIds.has(e.source) && nodeIds.has(e.target))
      .map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] })),
  });

  const coords = new Map(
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
    nodes: diagram.nodes.map((n) => ({
      ...n,
      layout: coords.get(n.id) ?? n.layout ?? { x: 0, y: 0, width: 210, height: 72 },
    })),
  };
}
