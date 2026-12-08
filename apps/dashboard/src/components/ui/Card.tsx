import React from 'react';

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {}

export function Card({ style, children, ...props }: CardProps) {
  return (
    <div
      style={{
        backgroundColor: 'var(--bg-primary)',
        border: '1px solid var(--border-default)',
        borderRadius: 'var(--radius-lg)',
        padding: 'var(--space-5)',
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--space-3)',
        ...style,
      }}
      {...props}
    >
      {children}
    </div>
  );
}

export function CardHeader({ style, children, ...props }: CardProps) {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--space-1)',
        ...style,
      }}
      {...props}
    >
      {children}
    </div>
  );
}

export function CardTitle({
  style,
  children,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h3
      style={{
        margin: 0,
        fontSize: 'var(--text-section-title)',
        fontWeight: 600,
        color: 'var(--text-primary)',
        ...style,
      }}
      {...props}
    >
      {children}
    </h3>
  );
}

export function CardDescription({
  style,
  children,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement>) {
  return (
    <p
      style={{
        margin: 0,
        fontSize: 'var(--text-supporting)',
        color: 'var(--text-secondary)',
        ...style,
      }}
      {...props}
    >
      {children}
    </p>
  );
}

export function CardContent({ style, children, ...props }: CardProps) {
  return (
    <div style={{ fontSize: 'var(--text-body)', ...style }} {...props}>
      {children}
    </div>
  );
}
