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
} from '@/components/ui';

export interface GitHubSettingsProps {
  connected: boolean;
  tokenHint: string | null;
  authorizedPrivateRepos: string[];
  rateLimitRemaining: number | null;
  rateLimitMax: number | null;
  busy?: boolean;
  error?: string | null;
  onConnect: (token: string, privateRepos: string[]) => Promise<void>;
  onDisconnect: () => Promise<void>;
}

export function GitHubSettings({
  connected,
  tokenHint,
  authorizedPrivateRepos,
  rateLimitRemaining,
  rateLimitMax,
  busy = false,
  error = null,
  onConnect,
  onDisconnect,
}: GitHubSettingsProps) {
  const [token, setToken] = useState('');
  const [privateReposText, setPrivateReposText] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token.trim()) return;
    const repos = privateReposText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    await onConnect(token.trim(), repos);
    setToken('');
    setPrivateReposText('');
  };

  return (
    <Card data-testid="github-settings">
      <CardHeader>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <CardTitle>GitHub Research Integration</CardTitle>
          <Badge variant={connected ? 'success' : 'neutral'}>
            {connected ? `Connected (${tokenHint ?? 'token'})` : 'Public mode (no token)'}
          </Badge>
        </div>
        <CardDescription>
          Public repository research works without authentication (60 req/hr). Connecting a read-only fine-grained PAT increases quota to 5,000 req/hr and enables explicitly authorized private repositories.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          {error && (
            <div
              role="alert"
              style={{
                padding: 'var(--space-2)',
                borderRadius: 'var(--radius-sm)',
                backgroundColor: 'var(--color-error-bg)',
                color: 'var(--color-error)',
                fontSize: 'var(--text-supporting)',
              }}
            >
              {error}
            </div>
          )}

          {rateLimitRemaining !== null && (
            <div style={{ fontSize: 'var(--text-supporting)', color: 'var(--text-secondary)' }}>
              Remaining API quota: <strong>{rateLimitRemaining}</strong>
              {rateLimitMax !== null ? ` / ${rateLimitMax}` : ''}
            </div>
          )}

          {connected ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
              <div style={{ fontSize: 'var(--text-supporting)' }}>
                Authorized private repos:{' '}
                {authorizedPrivateRepos.length > 0
                  ? authorizedPrivateRepos.join(', ')
                  : 'None (public only)'}
              </div>
              <div>
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={busy}
                  onClick={() => void onDisconnect()}
                >
                  Disconnect GitHub
                </Button>
              </div>
            </div>
          ) : (
            <form
              onSubmit={(e) => void handleSubmit(e)}
              style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}
            >
              <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <span style={{ fontSize: 'var(--text-supporting)', fontWeight: 500 }}>
                  Fine-grained PAT (read-only metadata/contents)
                </span>
                <input
                  type="password"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="github_pat_..."
                  style={{
                    padding: 'var(--space-2)',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-default)',
                  }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <span style={{ fontSize: 'var(--text-supporting)', fontWeight: 500 }}>
                  Authorized Private Repositories (comma-separated owner/repo, optional)
                </span>
                <input
                  type="text"
                  value={privateReposText}
                  onChange={(e) => setPrivateReposText(e.target.value)}
                  placeholder="org/private-repo"
                  style={{
                    padding: 'var(--space-2)',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-default)',
                  }}
                />
              </label>
              <div>
                <Button type="submit" variant="primary" size="sm" disabled={busy || !token.trim()}>
                  Connect GitHub
                </Button>
              </div>
            </form>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
