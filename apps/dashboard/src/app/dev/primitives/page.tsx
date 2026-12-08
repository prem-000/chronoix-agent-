'use client';

import React, { useState } from 'react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Dialog,
  Skeleton,
  Tooltip,
} from '@/components/ui';

const COLOR_TOKENS = [
  { name: 'Background', varName: '--bg-primary', hex: '#FFFFFF' },
  { name: 'Secondary bg', varName: '--bg-secondary', hex: '#F8FAFC' },
  { name: 'Sidebar', varName: '--bg-sidebar', hex: '#F9FAFB' },
  { name: 'Primary text', varName: '--text-primary', hex: '#111827' },
  { name: 'Secondary text', varName: '--text-secondary', hex: '#6B7280' },
  { name: 'Border', varName: '--border-default', hex: '#E5E7EB' },
  { name: 'Primary blue', varName: '--color-primary', hex: '#2563EB' },
  { name: 'Success', varName: '--color-success', hex: '#16A34A' },
  { name: 'Warning', varName: '--color-warning', hex: '#D97706' },
  { name: 'Error', varName: '--color-error', hex: '#DC2626' },
];

export default function PrimitivesDevPage() {
  const [dialogOpen, setDialogOpen] = useState(false);

  return (
    <main
      style={{
        maxWidth: 'var(--container-max-width)',
        margin: '0 auto',
        padding: 'var(--space-6) var(--space-4)',
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--space-6)',
        backgroundColor: 'var(--bg-secondary)',
        minHeight: '100vh',
      }}
    >
      <header>
        <h1 style={{ margin: 0, fontSize: 'var(--text-page-title)', fontWeight: 700 }}>
          D0 Design Primitives (Dev Only)
        </h1>
        <p style={{ margin: 'var(--space-1) 0 0', fontSize: 'var(--text-supporting)', color: 'var(--text-secondary)' }}>
          Verification surface for Chronix neutral light tokens, typography, and accessible UI primitives.
        </p>
      </header>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
          gap: 'var(--space-4)',
        }}
      >
        <Card>
          <CardHeader>
            <CardTitle>Buttons</CardTitle>
            <CardDescription>Primary, secondary, destructive, and disabled states.</CardDescription>
          </CardHeader>
          <CardContent>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
              <Button variant="primary">Primary</Button>
              <Button variant="secondary">Secondary</Button>
              <Button variant="destructive">Destructive</Button>
              <Button variant="primary" disabled>
                Disabled
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Badges</CardTitle>
            <CardDescription>Status and informational variants.</CardDescription>
          </CardHeader>
          <CardContent>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
              <Badge variant="neutral">Neutral</Badge>
              <Badge variant="info">Info</Badge>
              <Badge variant="success">Verified</Badge>
              <Badge variant="warning">Stale</Badge>
              <Badge variant="error">Denied</Badge>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Dialog & Tooltip</CardTitle>
            <CardDescription>Keyboard-accessible modal and pointer/focus tooltip.</CardDescription>
          </CardHeader>
          <CardContent>
            <div style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'center' }}>
              <Button onClick={() => setDialogOpen(true)}>Open Dialog</Button>
              <Tooltip content="Read-only workspace access">
                <Button variant="secondary">Hover or Focus Me</Button>
              </Tooltip>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Skeletons</CardTitle>
            <CardDescription>Loading placeholders with reduced-motion support.</CardDescription>
          </CardHeader>
          <CardContent>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
              <Skeleton width="60%" height="1.25rem" />
              <Skeleton width="100%" height="0.875rem" />
              <Skeleton width="85%" height="0.875rem" />
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Color Tokens</CardTitle>
          <CardDescription>Agreed neutral light theme palette.</CardDescription>
        </CardHeader>
        <CardContent>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))',
              gap: 'var(--space-3)',
            }}
          >
            {COLOR_TOKENS.map((t) => (
              <div
                key={t.varName}
                style={{
                  border: '1px solid var(--border-default)',
                  borderRadius: 'var(--radius-md)',
                  padding: 'var(--space-3)',
                  backgroundColor: 'var(--bg-primary)',
                }}
              >
                <div
                  style={{
                    height: '28px',
                    borderRadius: 'var(--radius-sm)',
                    backgroundColor: `var(${t.varName})`,
                    border: '1px solid var(--border-default)',
                    marginBottom: 'var(--space-2)',
                  }}
                />
                <div style={{ fontSize: 'var(--text-supporting)', fontWeight: 600 }}>{t.name}</div>
                <div style={{ fontSize: 'var(--text-metadata)', color: 'var(--text-secondary)' }}>
                  {t.hex} ({t.varName})
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <Dialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        title="Confirm Workspace Authorization"
        description="Workspaces are authorized strictly in read-only mode."
      >
        <p style={{ margin: 0, fontSize: 'var(--text-body)' }}>
          Chronix never modifies files in your authorized workspace.
        </p>
      </Dialog>
    </main>
  );
}
