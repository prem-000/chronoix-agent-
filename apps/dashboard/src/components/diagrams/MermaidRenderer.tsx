'use client';

import React, { useEffect, useId, useState } from 'react';
import { Button } from '@/components/ui';

export interface MermaidRendererProps {
  source: string;
}

export function MermaidRenderer({ source }: MermaidRendererProps) {
  const renderId = useId().replace(/[^A-Za-z0-9_]/g, '_');
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function renderDiagram() {
      try {
        const mermaidMod = await import('mermaid');
        const mermaid = mermaidMod.default;
        mermaid.initialize({
          startOnLoad: false,
          theme: 'neutral',
          securityLevel: 'strict',
        });
        await mermaid.parse(source);
        const result = await mermaid.render(`m_${renderId}`, source);
        if (!cancelled) {
          setSvg(result.svg);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setSvg(null);
          setError(err instanceof Error ? err.message : 'Invalid Mermaid syntax');
        }
      }
    }
    void renderDiagram();
    return () => {
      cancelled = true;
    };
  }, [source, renderId]);

  return (
    <div
      data-testid="mermaid-renderer"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--space-2)',
        padding: 'var(--space-3)',
        backgroundColor: 'var(--bg-primary)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setShowSource((v) => !v)}
        >
          {showSource ? 'Hide Source' : 'View Source'}
        </Button>
      </div>

      {error && (
        <div
          role="alert"
          style={{
            padding: 'var(--space-3)',
            borderRadius: 'var(--radius-md)',
            backgroundColor: 'var(--color-error-bg)',
            color: 'var(--color-error)',
            fontSize: 'var(--text-supporting)',
          }}
        >
          Mermaid syntax error: {error}
        </div>
      )}

      {!error && svg && (
        <div
          data-testid="mermaid-svg-container"
          style={{ overflowX: 'auto' }}
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      )}

      {showSource && (
        <pre
          data-testid="mermaid-source-view"
          style={{
            margin: 0,
            padding: 'var(--space-3)',
            borderRadius: 'var(--radius-md)',
            backgroundColor: 'var(--bg-secondary)',
            border: '1px solid var(--border-default)',
            fontSize: 'var(--text-metadata)',
            overflowX: 'auto',
          }}
        >
          {source}
        </pre>
      )}
    </div>
  );
}
