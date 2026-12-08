'use client';

import React from 'react';
import { Badge, Button } from '@/components/ui';
import type { WorkspaceRecord } from '@/types/contracts';

export interface TopbarProps {
  title: string;
  workspace: WorkspaceRecord | null;
  onOpenMobileMenu: () => void;
}

export function Topbar({ title, workspace, onOpenMobileMenu }: TopbarProps) {
  return (
    <header
      className="chronix-topbar"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 'var(--space-3)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', minWidth: 0, flex: 1 }}>
        <Button
          variant="secondary"
          size="sm"
          aria-label="Open navigation menu"
          onClick={onOpenMobileMenu}
          className="chronix-mobile-menu"
          style={{ display: 'none', padding: '5px 8px' }}
        >
          ☰
        </Button>
        <h1
          className="chronix-header-title"
          style={{
            margin: 0,
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            fontSize: '18px',
            fontWeight: 650,
            letterSpacing: '-0.02em',
            color: 'var(--text-primary)',
          }}
        >
          {title}
        </h1>
      </div>
      <div className="chronix-header-context" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', minWidth: 0 }}>
        {workspace ? (
          <>
            <Badge variant="info" style={{ maxWidth: 220, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {workspace.name}
            </Badge>
            <Badge variant="neutral">Read-only</Badge>
          </>
        ) : (
          <Badge variant="warning">No workspace</Badge>
        )}
      </div>
    </header>
  );
}
