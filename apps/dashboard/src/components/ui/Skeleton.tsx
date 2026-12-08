import React from 'react';
import { cn } from '@/lib/cn';

export interface SkeletonProps extends React.HTMLAttributes<HTMLDivElement> {
  width?: string | number;
  height?: string | number;
}

export function Skeleton({
  width = '100%',
  height = '1rem',
  className,
  style,
  ...props
}: SkeletonProps) {
  return (
    <div
      role="status"
      aria-label="Loading"
      className={cn('chronix-skeleton', className)}
      style={{
        width,
        height,
        ...style,
      }}
      {...props}
    />
  );
}
