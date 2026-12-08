'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui';
import type { WorkspaceRecord } from '@/types/contracts';

export interface MessageComposerProps {
  workspace: WorkspaceRecord | null;
  running: boolean;
  disabled?: boolean;
  error?: string | null;
  value?: string;
  onValueChange?: (value: string) => void;
  focusRequest?: number;
  onSend: (message: string) => Promise<void>;
  onStop: () => Promise<void>;
}

export function MessageComposer({
  workspace,
  running,
  disabled = false,
  error = null,
  value,
  onValueChange,
  focusRequest = 0,
  onSend,
  onStop,
}: MessageComposerProps) {
  const [internalText, setInternalText] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const text = value ?? internalText;
  const setText = (next: string) => {
    if (value === undefined) setInternalText(next);
    onValueChange?.(next);
  };

  useEffect(() => {
    if (focusRequest > 0 && !disabled && !running) inputRef.current?.focus();
  }, [disabled, focusRequest, running]);

  const submit = async () => {
    const trimmed = text.trim();
    if (!trimmed || running || disabled) return;
    setText('');
    await onSend(trimmed);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  };

  return (
    <div
      style={{
        borderTop: '1px solid var(--border-subtle)',
        padding: '14px clamp(16px, 3vw, 34px) 18px',
        backgroundColor: 'var(--bg-header)',
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--space-2)',
      }}
    >
      {error && (
        <div
          role="alert"
          style={{
            fontSize: 'var(--text-supporting)',
            color: 'var(--color-error)',
            backgroundColor: 'var(--color-error-bg)',
            padding: 'var(--space-2) var(--space-3)',
            borderRadius: 'var(--radius-md)',
          }}
        >
          {error}
        </div>
      )}

      <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'flex-end' }}>
        <textarea
          ref={inputRef}
          aria-label="Message input"
          rows={1}
          value={text}
          disabled={running || disabled}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={workspace ? 'Ask about this workspace…' : 'Ask a question about your workspace…'}
          className="chronix-focusable"
          style={{
            flex: 1,
            minHeight: 42,
            maxHeight: 150,
            resize: 'none',
            padding: '10px 12px',
            borderRadius: 9,
            border: '1px solid var(--border-subtle)',
            backgroundColor: 'var(--bg-primary)',
            fontFamily: 'var(--font-sans)',
            fontSize: 'var(--text-body)',
          }}
        />
        {running ? (
          <Button variant="destructive" onClick={() => void onStop()}>
            Stop
          </Button>
        ) : (
          <Button
            variant="primary"
            disabled={disabled || !text.trim()}
            onClick={() => void submit()}
            aria-label="Send message"
            style={{ minWidth: 42, minHeight: 42, padding: '8px 12px', borderRadius: 9 }}
          >
            <span aria-hidden="true" style={{ fontSize: 16, transform: 'translateX(1px)' }}>↑</span>
            <span className="chronix-send-label">Send</span>
          </Button>
        )}
      </div>
    </div>
  );
}
