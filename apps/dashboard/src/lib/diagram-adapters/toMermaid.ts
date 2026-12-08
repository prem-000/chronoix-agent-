import type { Diagram } from '@/types/contracts';

function sanitizeId(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_]/g, '_');
}

function sanitizeLabel(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, '')
    .replace(/["`]/g, "'")
    .replace(/\r?\n/g, ' ')
    .trim();
}

export function toMermaidSource(diagram: Diagram): string {
  if (diagram.mermaid_source && diagram.mermaid_source.trim().length > 0) {
    return diagram.mermaid_source;
  }
  const dir = diagram.renderer_hints?.direction ?? (diagram.layout_mode === 'TB' ? 'TB' : 'LR');
  const lines: string[] = [`flowchart ${dir}`];
  for (const node of diagram.nodes) {
    lines.push(`  ${sanitizeId(node.id)}["${sanitizeLabel(node.label)}"]`);
  }
  for (const edge of diagram.edges) {
    const arrow = edge.verification_status === 'Inferred' ? '-.->' : '-->';
    lines.push(
      `  ${sanitizeId(edge.source)} ${arrow}|"${sanitizeLabel(edge.label ?? edge.relationship)}"| ${sanitizeId(edge.target)}`,
    );
  }
  return lines.join('\n');
}
