import type { Diagram } from '../../types/contracts.js';

function sanitizeMermaidId(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_]/g, '_');
}

function sanitizeMermaidLabel(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, '')
    .replace(/["`]/g, "'")
    .replace(/\r?\n/g, ' ')
    .trim();
}

export function exportDiagramToMermaid(diagram: Diagram): string {
  const dir = diagram.renderer_hints?.direction ?? (diagram.layout_mode === 'TB' ? 'TB' : 'LR');
  const lines: string[] = [`flowchart ${dir}`];

  const grouped = new Map<string, typeof diagram.nodes>();
  const ungrouped: typeof diagram.nodes = [];

  for (const node of diagram.nodes) {
    if (node.group_id) {
      const list = grouped.get(node.group_id) ?? [];
      list.push(node);
      grouped.set(node.group_id, list);
    } else {
      ungrouped.push(node);
    }
  }

  const renderNode = (node: (typeof diagram.nodes)[number], indent: string) => {
    const id = sanitizeMermaidId(node.id);
    const statusTag = node.verification_status ? ` [${node.verification_status}]` : '';
    const label = sanitizeMermaidLabel(`${node.label}${statusTag}`);
    return `${indent}${id}["${label}"]`;
  };

  for (const group of diagram.groups ?? []) {
    const gid = sanitizeMermaidId(group.id);
    const glabel = sanitizeMermaidLabel(group.label);
    lines.push(`  subgraph ${gid}["${glabel}"]`);
    for (const node of grouped.get(group.id) ?? []) {
      lines.push(renderNode(node, '    '));
    }
    lines.push('  end');
  }

  for (const node of ungrouped) {
    lines.push(renderNode(node, '  '));
  }

  for (const edge of diagram.edges) {
    const src = sanitizeMermaidId(edge.source);
    const tgt = sanitizeMermaidId(edge.target);
    const label = sanitizeMermaidLabel(edge.label ?? edge.relationship);
    const arrow = edge.verification_status === 'Inferred' ? '-.->' : '-->';
    lines.push(`  ${src} ${arrow}|"${label}"| ${tgt}`);
  }

  return lines.join('\n');
}
