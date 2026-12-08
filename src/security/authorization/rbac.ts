import type { AuthPrincipal } from '../sessions/sessionManager.js';

export type Permission =
  | 'workspace:read'
  | 'workspace:index'
  | 'conversation:read'
  | 'conversation:write'
  | 'run:create'
  | 'run:cancel'
  | 'research:read'
  | 'evaluation:read'
  | 'credential:manage';

export class ForbiddenError extends Error {
  readonly statusCode = 403;
  readonly code = 'unauthorized';

  constructor(message: string) {
    super(message);
    this.name = 'ForbiddenError';
  }
}

export function assertPermission(
  principal: AuthPrincipal,
  required: Permission,
): void {
  if (!principal.permissions.includes(required)) {
    throw new ForbiddenError(`Missing required permission: ${required}`);
  }
}

export function assertResourceOwnership(
  resourceOwnerId: string,
  principalUserId: string,
  resourceLabel: string,
): void {
  if (resourceOwnerId !== principalUserId) {
    throw new ForbiddenError(
      `Access denied: ${resourceLabel} does not belong to the authenticated tenant`,
    );
  }
}
