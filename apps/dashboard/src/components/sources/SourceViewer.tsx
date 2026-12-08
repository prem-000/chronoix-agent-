'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Dialog } from '@/components/ui';
import { chronixApi } from '@/lib/api-client';
import type { WorkspaceRecord } from '@/types/contracts';

export interface SourceCitation {
  path: string;
  lineStart?: number;
  lineEnd?: number;
  note?: string;
}

export interface SourceViewerProps {
  citation: SourceCitation | null;
  workspace: WorkspaceRecord | null;
  onClose: () => void;
}

export function SourceViewer({ citation, workspace, onClose }: SourceViewerProps) {
  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!citation || !workspace) {
      setContent(null);
      setError(null);
      return;
    }

    let cancelled = false;
    setContent(null);
    setError(null);
    void chronixApi.getWorkspaceFile(workspace.id, citation.path)
      .then(({ file }) => {
        if (!cancelled) setContent(file.content);
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setError(reason instanceof Error ? reason.message : 'Unable to read this source file.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [citation, workspace]);

  const lines = useMemo(() => content?.split(/\r?\n/) ?? [], [content]);
  const lineStart = citation?.lineStart;
  const lineEnd = citation?.lineEnd ?? lineStart;

  useEffect(() => {
    if (!citation || !lineStart || content === null) return;
    document.getElementById(`source-line-${lineStart}`)?.scrollIntoView({ block: 'center' });
  }, [citation, content, lineStart]);

  const title = citation
    ? `${citation.path}${lineStart ? `:${lineStart}${lineEnd && lineEnd !== lineStart ? `-${lineEnd}` : ''}` : ''}`
    : 'Source';

  return (
    <Dialog
      open={citation !== null}
      onClose={onClose}
      title="Source"
      className="chronix-source-dialog"
      description={workspace ? `${workspace.name} · read-only` : 'No workspace is attached'}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minHeight: 0 }}>
        <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 13, fontWeight: 650 }}>
          {title}
        </div>
        {citation?.note && <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>{citation.note}</div>}
        {!workspace && (
          <div role="alert" style={{ color: 'var(--color-error)', fontSize: 13 }}>
            Attach an authorized workspace to view cited files.
          </div>
        )}
        {workspace && content === null && !error && (
          <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>Loading read-only source…</div>
        )}
        {error && <div role="alert" style={{ color: 'var(--color-error)', fontSize: 13 }}>{error}</div>}
        {content !== null && (
          <pre className="chronix-source-code" aria-label={`Source code for ${citation?.path ?? 'file'}`}>
            {lines.map((line, index) => {
              const lineNumber = index + 1;
              const highlighted = Boolean(lineStart && lineEnd && lineNumber >= lineStart && lineNumber <= lineEnd);
              return (
                <code
                  key={lineNumber}
                  id={`source-line-${lineNumber}`}
                  className="chronix-source-line"
                  data-highlighted={highlighted}
                >
                  <span style={{ display: 'inline-block', width: 48, userSelect: 'none', color: '#a9a3b5' }}>
                    {lineNumber}
                  </span>
                  {line || ' '}
                  {'\n'}
                </code>
              );
            })}
          </pre>
        )}
      </div>
    </Dialog>
  );
}
