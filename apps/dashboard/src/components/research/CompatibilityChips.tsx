import React from 'react';
import { Badge, type BadgeVariant } from '@/components/ui';
import type { GitHubCompatibility } from '@/types/contracts';

export interface CompatibilityChipsProps {
  compatibility: GitHubCompatibility;
}

function statusToVariant(status: string): BadgeVariant {
  switch (status) {
    case 'Compatible':
    case 'Low':
      return 'success';
    case 'Partially compatible':
    case 'Medium':
      return 'warning';
    case 'Incompatible':
    case 'High':
      return 'error';
    default:
      return 'neutral';
  }
}

export function CompatibilityChips({ compatibility }: CompatibilityChipsProps) {
  const dims = compatibility.dimensions;
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-1)' }}>
      <Badge variant={statusToVariant(compatibility.overall_status)}>
        Overall: {compatibility.overall_status}
      </Badge>
      <Badge variant={statusToVariant(dims.language)}>Lang: {dims.language}</Badge>
      <Badge variant={statusToVariant(dims.framework)}>Framework: {dims.framework}</Badge>
      <Badge variant={statusToVariant(dims.dependency)}>Deps: {dims.dependency}</Badge>
      <Badge variant={statusToVariant(dims.integration_complexity)}>
        Complexity: {dims.integration_complexity}
      </Badge>
    </div>
  );
}
