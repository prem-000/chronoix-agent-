import type { Diagram } from '../../types/contracts.js';

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function statusBadgeSymbol(status?: string): string {
  switch (status) {
    case 'Verified':
      return '[✓ Verified]';
    case 'Inferred':
      return '[~ Inferred]';
    case 'Conflicting':
      return '[! Conflicting]';
    case 'Unavailable':
      return '[? Unavailable]';
    default:
      return '[Unverified]';
  }
}

export function exportDiagramToSvg(diagram: Diagram): string {
  const padding = 40;
  const defaultW = 200;
  const defaultH = 68;

  const positioned = diagram.nodes.map((node, idx) => {
    const x = node.layout?.x ?? (idx % 4) * 240;
    const y = node.layout?.y ?? Math.floor(idx / 4) * 120;
    const width = node.layout?.width ?? defaultW;
    const height = node.layout?.height ?? defaultH;
    return { node, x, y, width, height };
  });

  if (positioned.length === 0) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="120" viewBox="0 0 400 120" preserveAspectRatio="xMidYMid meet"><rect width="400" height="120" fill="#FFFFFF"/><text x="20" y="64" font-family="Inter, sans-serif" font-size="14" fill="#6B7280">${escapeXml(diagram.title)} (empty)</text></svg>`;
  }

  const minX = Math.min(...positioned.map((p) => p.x)) - padding;
  const minY = Math.min(...positioned.map((p) => p.y)) - padding;
  const maxX = Math.max(...positioned.map((p) => p.x + p.width)) + padding;
  const maxY = Math.max(...positioned.map((p) => p.y + p.height)) + padding;
  const totalW = Math.max(320, Math.ceil(maxX - minX));
  const totalH = Math.max(200, Math.ceil(maxY - minY));

  const posMap = new Map(positioned.map((p) => [p.node.id, p]));

  const edgeSvg = diagram.edges
    .map((edge) => {
      const s = posMap.get(edge.source);
      const t = posMap.get(edge.target);
      if (!s || !t) return '';
      const x1 = s.x + s.width / 2 - minX;
      const y1 = s.y + s.height / 2 - minY;
      const x2 = t.x + t.width / 2 - minX;
      const y2 = t.y + t.height / 2 - minY;
      const midX = (x1 + x2) / 2;
      const midY = (y1 + y2) / 2 - 6;
      const dash = edge.verification_status === 'Inferred' ? ' stroke-dasharray="5,4"' : '';
      const lbl = escapeXml(edge.label ?? edge.relationship);
      return `<g class="edge"><line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#6B7280" stroke-width="1.5"${dash} marker-end="url(#arrow)"/><text x="${midX}" y="${midY}" text-anchor="middle" font-family="Inter, sans-serif" font-size="11" fill="#6B7280">${lbl}</text></g>`;
    })
    .join('\n  ');

  const nodeSvg = positioned
    .map(({ node, x, y, width, height }) => {
      const rx = x - minX;
      const ry = y - minY;
      const label = escapeXml(node.label.slice(0, 28));
      const meta = escapeXml(`${node.node_type} ${statusBadgeSymbol(node.verification_status)}`);
      const stroke =
        node.verification_status === 'Verified'
          ? '#16A34A'
          : node.verification_status === 'Conflicting'
            ? '#DC2626'
            : '#2563EB';
      return `<g class="node" data-id="${escapeXml(node.id)}"><rect x="${rx}" y="${ry}" width="${width}" height="${height}" rx="8" fill="#FFFFFF" stroke="${stroke}" stroke-width="1.5"/><text x="${rx + 12}" y="${ry + 26}" font-family="Inter, sans-serif" font-size="13" font-weight="600" fill="#111827">${label}</text><text x="${rx + 12}" y="${ry + 46}" font-family="Inter, sans-serif" font-size="11" fill="#6B7280">${meta}</text></g>`;
    })
    .join('\n  ');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${totalH}" viewBox="0 0 ${totalW} ${totalH}" preserveAspectRatio="xMidYMid meet">`,
    `  <defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#6B7280"/></marker></defs>`,
    `  <rect width="${totalW}" height="${totalH}" fill="#FFFFFF"/>`,
    `  ${edgeSvg}`,
    `  ${nodeSvg}`,
    `</svg>`,
  ].join('\n');
}
