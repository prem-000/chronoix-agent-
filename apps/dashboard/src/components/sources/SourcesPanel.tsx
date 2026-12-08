'use client';

import React, { useMemo, useState } from 'react';
import { SourceViewer, type SourceCitation } from './SourceViewer';
import type { ConversationMessage, Plan, WorkspaceRecord } from '@/types/contracts';

type EvidenceLike = {
  locator?: unknown;
  file_path?: unknown;
  line_start?: unknown;
  line_end?: unknown;
  line_range?: unknown;
  note?: unknown;
};

function parseLineRange(raw: string): { path: string; lineStart?: number; lineEnd?: number } {
  const match = raw.match(/^(.*?):(\d+)(?:-(\d+))?$/);
  if (!match) return { path: raw };
  const path = match[1]?.trim() ?? raw;
  const lineStart = Number(match[2]);
  const lineEnd = match[3] ? Number(match[3]) : lineStart;
  return {
    path,
    ...(Number.isSafeInteger(lineStart) && lineStart > 0 ? { lineStart } : {}),
    ...(Number.isSafeInteger(lineEnd) && lineEnd > 0 ? { lineEnd } : {}),
  };
}

function isReadableWorkspacePath(path: string): boolean {
  if (!path || path.startsWith('workspace:') || /^https?:\/\//i.test(path)) return false;
  if (/^[a-z]:[\\/]/i.test(path) || path.startsWith('/') || path.startsWith('\\')) return false;
  return path.includes('/') || /\.[a-z0-9]+$/i.test(path);
}

function citationFrom(value: unknown): SourceCitation | null {
  if (typeof value === 'string') {
    const parsed = parseLineRange(value.trim().replace(/^`|`$/g, ''));
    return isReadableWorkspacePath(parsed.path) ? parsed : null;
  }
  if (!value || typeof value !== 'object') return null;

  const evidence = value as EvidenceLike;
  const locator = typeof evidence.locator === 'string'
    ? evidence.locator
    : typeof evidence.file_path === 'string'
      ? evidence.file_path
      : null;
  if (!locator) return null;
  const parsed = parseLineRange(locator.trim());
  if (!isReadableWorkspacePath(parsed.path)) return null;

  const lineStart = typeof evidence.line_start === 'number'
    ? evidence.line_start
    : parsed.lineStart;
  const lineEnd = typeof evidence.line_end === 'number'
    ? evidence.line_end
    : parsed.lineEnd;
  if (typeof evidence.line_range === 'string' && !lineStart) {
    const rangeMatch = evidence.line_range.match(/^(\d+)(?:-(\d+))?$/);
    if (rangeMatch) {
      return {
        path: parsed.path,
        lineStart: Number(rangeMatch[1]),
        lineEnd: Number(rangeMatch[2] ?? rangeMatch[1]),
        ...(typeof evidence.note === 'string' ? { note: evidence.note } : {}),
      };
    }
  }

  return {
    path: parsed.path,
    ...(typeof lineStart === 'number' && lineStart > 0 ? { lineStart } : {}),
    ...(typeof lineEnd === 'number' && lineEnd > 0 ? { lineEnd } : {}),
    ...(typeof evidence.note === 'string' ? { note: evidence.note } : {}),
  };
}

export function collectCitations(
  messages: ConversationMessage[],
  plan: Plan | null,
): SourceCitation[] {
  const citations: SourceCitation[] = [];
  const push = (raw: unknown) => {
    const citation = citationFrom(raw);
    if (!citation) return;
    const existingIndex = citations.findIndex((item) => item.path === citation.path);
    if (existingIndex < 0) {
      citations.push(citation);
    } else if (!citations[existingIndex]?.lineStart && citation.lineStart) {
      citations[existingIndex] = citation;
    }
  };

  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    const refs = message.metadata?.evidence_refs;
    if (Array.isArray(refs)) refs.forEach(push);
  }
  plan?.steps.forEach((step) => step.evidence_refs?.forEach(push));
  return citations;
}

export interface SourcesPanelProps {
  workspace: WorkspaceRecord | null;
  messages: ConversationMessage[];
  plan: Plan | null;
  hideHeading?: boolean;
}

export function SourcesPanel({ workspace, messages, plan, hideHeading = false }: SourcesPanelProps) {
  const [selected, setSelected] = useState<SourceCitation | null>(null);
  const citations = useMemo(() => collectCitations(messages, plan), [messages, plan]);

  return (
    <section aria-labelledby="sources-panel-title">
      {!hideHeading && (
        <h2 id="sources-panel-title" style={{ margin: 0, fontSize: 15, fontWeight: 680, letterSpacing: '-0.015em' }}>
          Sources
        </h2>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', marginTop: hideHeading ? 0 : 12 }}>
        {citations.length === 0 ? (
          <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 12, lineHeight: 1.5 }}>
            Cited files will appear here when the conversation has verified source evidence.
          </p>
        ) : (
          citations.map((citation) => (
            <button
              key={`${citation.path}:${citation.lineStart ?? ''}:${citation.lineEnd ?? ''}`}
              type="button"
              className="chronix-focusable"
              onClick={() => setSelected(citation)}
              style={{
                display: 'grid',
                gridTemplateColumns: '18px minmax(0, 1fr) auto',
                alignItems: 'center',
                gap: 8,
                width: '100%',
                padding: '11px 0',
                border: 0,
                borderTop: '1px solid var(--border-subtle)',
                background: 'transparent',
                color: 'var(--text-primary)',
                cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              <span aria-hidden="true" style={{ color: 'var(--color-brand)', fontSize: 14 }}>▱</span>
              <span style={{ minWidth: 0 }}>
                <span
                  style={{
                    display: 'block',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    fontSize: 12,
                    fontWeight: 560,
                  }}
                >
                  {citation.path.split('/').pop()}
                </span>
                <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text-muted)', fontSize: 11 }}>
                  {citation.lineStart ? `${citation.path}:${citation.lineStart}${citation.lineEnd && citation.lineEnd !== citation.lineStart ? `-${citation.lineEnd}` : ''}` : citation.path}
                </span>
              </span>
              <span aria-hidden="true" style={{ color: 'var(--text-muted)' }}>›</span>
            </button>
          ))
        )}
      </div>
      <SourceViewer citation={selected} workspace={workspace} onClose={() => setSelected(null)} />
    </section>
  );
}
