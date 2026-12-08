import React from 'react';

export type BadgeVariant = 'neutral' | 'info' | 'success' | 'warning' | 'error';

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
}

const BADGE_STYLES: Record<BadgeVariant, React.CSSProperties> = {
  neutral: {
    backgroundColor: 'var(--bg-secondary)',
    color: 'var(--text-secondary)',
    border: '1px solid var(--border-default)',
  },
  info: {
    backgroundColor: 'var(--color-brand-soft)',
    color: 'var(--color-brand-ink)',
    border: '1px solid #d9d1ff',
  },
  success: {
    backgroundColor: 'var(--color-success-bg)',
    color: 'var(--color-success)',
    border: '1px solid var(--color-success)',
  },
  warning: {
    backgroundColor: 'var(--color-warning-bg)',
    color: 'var(--color-warning)',
    border: '1px solid var(--color-warning)',
  },
  error: {
    backgroundColor: 'var(--color-error-bg)',
    color: 'var(--color-error)',
    border: '1px solid var(--color-error)',
  },
};

export function Badge({
  variant = 'neutral',
  style,
  children,
  ...props
}: BadgeProps) {
  return (
    <span
      data-variant={variant}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        padding: '2px var(--space-2)',
        borderRadius: 'var(--radius-full)',
        fontSize: 'var(--text-metadata)',
        fontWeight: 500,
        lineHeight: 1.4,
        ...BADGE_STYLES[variant],
        ...style,
      }}
      {...props}
    >
      {children}
    </span>
  );
}
