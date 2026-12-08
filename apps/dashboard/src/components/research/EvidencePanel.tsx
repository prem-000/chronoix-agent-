'use client';

import React, { useState } from 'react';
import { Badge, Button, type BadgeVariant } from '@/components/ui';
import type { GitHubEvidence } from '@/types/contracts';

export interface EvidencePanelProps {
  evidence: GitHubEvidence[];
}

function evidenceVariant(status: GitHubEvidence['status']): BadgeVariant {
  switch (status) {
    case 'verified':
      return 'success';
    case 'weak':
      return 'warning';
    case 'unverified':
      return 'neutral';
    default:
      return 'error';
  }
}

export function EvidencePanel({ evidence }: EvidencePanelProps) {
  const [open, setOpen] = useState(false);
  const verifiedCount = evidence.filter((e) => e.status === 'verified').length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
        <Button
          variant="secondary"
          size="sm"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open
            ? 'Hide Evidence'
            : `Evidence (${verifiedCount} verified / ${evidence.length} total)`}
        </Button>
      </div>

      {open && (
        <div
          data-testid="evidence-panel-list"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--space-2)',
            padding: 'var(--space-2)',
            borderRadius: 'var(--radius-md)',
            backgroundColor: 'var(--bg-secondary)',
            border: '1px solid var(--border-default)',
          }}
        >
          {evidence.map((ev) => (
            <div
              key={ev.evidence_id}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '2px',
                fontSize: 'var(--text-metadata)',
                borderBottom: '1px solid var(--border-default)',
                paddingBottom: 'var(--space-1)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                <Badge variant={evidenceVariant(ev.status)}>{ev.status}</Badge>
                <Badge variant="neutral">{ev.strength}</Badge>
                <strong>{ev.technology}</strong>
              </div>
              <div>{ev.claim}</div>
              <div style={{ color: 'var(--text-secondary)' }}>
                {ev.file_path ? `${ev.file_path}${ev.line_range ? `:${ev.line_range}` : ''}` : 'Repository metadata'} — Retrieved: {ev.retrieved_at}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
