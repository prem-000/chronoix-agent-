'use client';

import React, { useEffect, useState } from 'react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui';
import type { WorkspaceIndex, WorkspaceRecord } from '@/types/contracts';
import { chronixApi, type WorkspaceFileEntry } from '@/lib/api-client';
import { SourceViewer, type SourceCitation } from '@/components/sources/SourceViewer';

export interface WorkspacePageProps {
  workspace: WorkspaceRecord | null;
  index: WorkspaceIndex | null;
  error: string | null;
  busy: boolean;
  view?: 'overview' | 'code';
  onAuthorize: (folderPath: string, name?: string) => Promise<void>;
  onReindex: () => Promise<void>;
  onRevoke: () => Promise<void>;
}

export function WorkspacePage({
  workspace,
  index,
  error,
  busy,
  onAuthorize,
  onReindex,
  onRevoke,
  view = 'overview',
}: WorkspacePageProps) {
  const [folderPath, setFolderPath] = useState('');
  const [wsName, setWsName] = useState('');
  const [entries, setEntries] = useState<WorkspaceFileEntry[]>([]);
  const [codePath, setCodePath] = useState('');
  const [codeBusy, setCodeBusy] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [selectedSource, setSelectedSource] = useState<SourceCitation | null>(null);

  useEffect(() => {
    if (view !== 'code' || !workspace) return;
    let cancelled = false;
    setCodeBusy(true);
    setCodeError(null);
    void chronixApi.listWorkspaceFiles(workspace.id, codePath)
      .then((result) => {
        if (!cancelled) setEntries(result.entries);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setCodeError(reason instanceof Error ? reason.message : 'Unable to list workspace files.');
      })
      .finally(() => {
        if (!cancelled) setCodeBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [codePath, view, workspace]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!folderPath.trim()) return;
    await onAuthorize(folderPath.trim(), wsName.trim() || undefined);
    setFolderPath('');
    setWsName('');
  };

  const indexedAtText =
    index && 'value' in index.indexed_at
      ? index.indexed_at.value
      : index && 'reason' in index.indexed_at
        ? index.indexed_at.reason
        : 'Not indexed yet';

  return (
    <div
      style={{
        maxWidth: '840px',
        margin: '0 auto',
        padding: 'var(--space-6) var(--space-4)',
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--space-4)',
      }}
    >
      <h2 style={{ margin: 0, fontSize: 'var(--text-page-title)', fontWeight: 700 }}>
        {view === 'code' ? 'Code' : 'Workspace'}
      </h2>

      {error && (
        <div
          role="alert"
          style={{
            padding: 'var(--space-3)',
            borderRadius: 'var(--radius-md)',
            backgroundColor: 'var(--color-error-bg)',
            border: '1px solid var(--color-error)',
            color: 'var(--color-error)',
            fontSize: 'var(--text-supporting)',
          }}
        >
          {error}
        </div>
      )}

      {view === 'code' && workspace ? (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Read-only code browser</CardTitle>
              <CardDescription>
                {workspace.name}{codePath ? ` / ${codePath}` : ''}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {codeError && (
                <div role="alert" style={{ color: 'var(--color-error)', fontSize: 'var(--text-supporting)', marginBottom: 'var(--space-3)' }}>
                  {codeError}
                </div>
              )}
              {codePath && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setCodePath((current) => current.split('/').slice(0, -1).join('/'))}
                  style={{ marginBottom: 'var(--space-3)' }}
                >
                  Back
                </Button>
              )}
              {codeBusy ? (
                <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--text-supporting)' }}>Loading files…</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', borderTop: '1px solid var(--border-default)' }}>
                  {entries.map((entry) => (
                    <button
                      key={entry.relative_path}
                      type="button"
                      className="chronix-focusable"
                      onClick={() => {
                        if (entry.type === 'directory') setCodePath(entry.relative_path);
                        else setSelectedSource({ path: entry.relative_path });
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 'var(--space-2)',
                        width: '100%',
                        padding: 'var(--space-2) 0',
                        border: 0,
                        borderBottom: '1px solid var(--border-default)',
                        background: 'transparent',
                        color: 'var(--text-primary)',
                        cursor: 'pointer',
                        textAlign: 'left',
                        fontSize: 'var(--text-supporting)',
                      }}
                    >
                      <span aria-hidden="true" style={{ color: 'var(--color-brand)' }}>{entry.type === 'directory' ? '□' : '▱'}</span>
                      <span>{entry.name}</span>
                      {entry.type === 'directory' && <span aria-hidden="true" style={{ marginLeft: 'auto', color: 'var(--text-secondary)' }}>›</span>}
                    </button>
                  ))}
                  {entries.length === 0 && !codeError && (
                    <span style={{ padding: 'var(--space-3) 0', color: 'var(--text-secondary)', fontSize: 'var(--text-supporting)' }}>
                      No readable files in this folder.
                    </span>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
          <SourceViewer citation={selectedSource} workspace={workspace} onClose={() => setSelectedSource(null)} />
        </>
      ) : workspace ? (
        <Card>
          <CardHeader>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <CardTitle>{workspace.name}</CardTitle>
              <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                <Badge variant="success">Read-only</Badge>
                <Badge variant={index?.status === 'indexed' ? 'info' : 'neutral'}>
                  {index?.status ?? 'not_indexed'}
                </Badge>
              </div>
            </div>
            <CardDescription>{workspace.canonical_root}</CardDescription>
          </CardHeader>
          <CardContent>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
              <div style={{ fontSize: 'var(--text-supporting)', color: 'var(--text-secondary)' }}>
                Last indexed: <strong>{indexedAtText}</strong>
              </div>
              {index && index.stack.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-1)' }}>
                  {index.stack.map((tech) => (
                    <Badge key={tech} variant="neutral">
                      {tech}
                    </Badge>
                  ))}
                </div>
              )}
              <div style={{ display: 'flex', gap: 'var(--space-2)', marginTop: 'var(--space-3)' }}>
                <Button variant="primary" disabled={busy} onClick={() => void onReindex()}>
                  {busy ? 'Indexing...' : 'Reindex Workspace'}
                </Button>
                <Button variant="destructive" disabled={busy} onClick={() => void onRevoke()}>
                  Revoke Access
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      ) : view === 'code' ? (
        <Card>
          <CardHeader>
            <CardTitle>No Workspace Connected</CardTitle>
            <CardDescription>Authorize a workspace to browse its files in read-only mode.</CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>No Workspace Connected</CardTitle>
            <CardDescription>
              Authorize a local project folder in read-only mode to inspect architecture, dependencies, and code.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              onSubmit={(e) => void handleSubmit(e)}
              style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}
            >
              <label style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
                <span style={{ fontSize: 'var(--text-supporting)', fontWeight: 500 }}>
                  Local Folder Path
                </span>
                <input
                  type="text"
                  value={folderPath}
                  onChange={(e) => setFolderPath(e.target.value)}
                  placeholder="C:\Users\ADMIN\projects\my-app"
                  className="chronix-focusable"
                  style={{
                    padding: 'var(--space-2) var(--space-3)',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-default)',
                    fontSize: 'var(--text-body)',
                  }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' }}>
                <span style={{ fontSize: 'var(--text-supporting)', fontWeight: 500 }}>
                  Display Name (optional)
                </span>
                <input
                  type="text"
                  value={wsName}
                  onChange={(e) => setWsName(e.target.value)}
                  placeholder="my-app"
                  className="chronix-focusable"
                  style={{
                    padding: 'var(--space-2) var(--space-3)',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-default)',
                    fontSize: 'var(--text-body)',
                  }}
                />
              </label>
              <div>
                <Button type="submit" variant="primary" disabled={busy || !folderPath.trim()}>
                  {busy ? 'Authorizing...' : 'Authorize Read-Only'}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
