import type { Diagram } from '@/types/contracts';

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildSanitizedSvg(diagram: Diagram): string {
  const padding = 40;
  const defaultW = 210;
  const defaultH = 72;

  const positioned = diagram.nodes.map((node, idx) => {
    const x = node.layout?.x ?? (idx % 4) * 240;
    const y = node.layout?.y ?? Math.floor(idx / 4) * 120;
    const width = node.layout?.width ?? defaultW;
    const height = node.layout?.height ?? defaultH;
    return { node, x, y, width, height };
  });

  if (positioned.length === 0) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="120" viewBox="0 0 400 120" preserveAspectRatio="xMidYMid meet"><rect width="400" height="120" fill="#FFFFFF"/><text x="20" y="64" font-family="Inter, sans-serif" font-size="14" fill="#6B7280">${escapeXml(diagram.title)}</text></svg>`;
  }

  const minX = Math.min(...positioned.map((p) => p.x)) - padding;
  const minY = Math.min(...positioned.map((p) => p.y)) - padding;
  const maxX = Math.max(...positioned.map((p) => p.x + p.width)) + padding;
  const maxY = Math.max(...positioned.map((p) => p.y + p.height)) + padding;
  const totalW = Math.max(320, Math.ceil(maxX - minX));
  const totalH = Math.max(200, Math.ceil(maxY - minY));

  const posMap = new Map(positioned.map((p) => [p.node.id, p]));

  const edgesSvg = diagram.edges
    .map((edge) => {
      const s = posMap.get(edge.source);
      const t = posMap.get(edge.target);
      if (!s || !t) return '';
      const x1 = s.x + s.width / 2 - minX;
      const y1 = s.y + s.height / 2 - minY;
      const x2 = t.x + t.width / 2 - minX;
      const y2 = t.y + t.height / 2 - minY;
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#6B7280" stroke-width="1.5"/>`;
    })
    .join('\n');

  const nodesSvg = positioned
    .map(({ node, x, y, width, height }) => {
      const rx = x - minX;
      const ry = y - minY;
      const label = escapeXml(node.label.slice(0, 28));
      const meta = escapeXml(`${node.node_type} [${node.verification_status ?? 'Unverified'}]`);
      return `<g><rect x="${rx}" y="${ry}" width="${width}" height="${height}" rx="8" fill="#FFFFFF" stroke="#2563EB" stroke-width="1.5"/><text x="${rx + 12}" y="${ry + 26}" font-family="Inter, sans-serif" font-size="13" font-weight="600" fill="#111827">${label}</text><text x="${rx + 12}" y="${ry + 46}" font-family="Inter, sans-serif" font-size="11" fill="#6B7280">${meta}</text></g>`;
    })
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${totalH}" viewBox="0 0 ${totalW} ${totalH}" preserveAspectRatio="xMidYMid meet"><rect width="${totalW}" height="${totalH}" fill="#FFFFFF"/>${edgesSvg}${nodesSvg}</svg>`;
}

export async function exportDiagramAsPngBlob(
  diagram: Diagram,
  scale = 2,
): Promise<Blob> {
  const svg = buildSanitizedSvg(diagram);
  const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);

  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Failed to rasterize SVG for PNG export'));
      img.src = url;
    });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, img.width * scale);
    canvas.height = Math.max(1, img.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0);

    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Failed to encode PNG'));
      }, 'image/png');
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}
