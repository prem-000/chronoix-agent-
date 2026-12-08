import fs from 'node:fs';
import path from 'node:path';
import ignoreModule, { type Ignore } from 'ignore';

const createIgnore = (
  typeof ignoreModule === 'function'
    ? ignoreModule
    : (ignoreModule as unknown as { default: () => Ignore }).default
) as unknown as () => Ignore;

/**
 * Default secret file patterns excluded unconditionally (SECURITY_AND_PRIVACY.md §4).
 * These cannot be overridden by .gitignore or .chronixignore.
 */
export const DEFAULT_SECRET_PATTERNS: readonly string[] = [
  '.env',
  '.env.*',
  '*.pem',
  '*.key',
  '*.p12',
  '*.pfx',
  '*.jks',
  '*.keystore',
  'id_rsa',
  'id_rsa.*',
  'id_ed25519',
  'id_ed25519.*',
  'id_ecdsa',
  'id_ecdsa.*',
  'id_dsa',
  'id_dsa.*',
  '.git/config',
  '.git/credentials',
  '.git-credentials',
  '.aws/',
  '.ssh/',
  '.gnupg/',
  '.kube/',
  '.azure/',
  '.gcp/',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '.docker/config.json',
  'secrets.json',
  'secrets.yaml',
  'secrets.yml',
  '.secrets',
];

/**
 * Default Chronix ignore patterns (always excluded from traversal/reading).
 */
export const DEFAULT_CHRONIX_IGNORES: readonly string[] = [
  '.git/',
  'node_modules/',
];

export type IgnoreReason = 'secret_excluded' | 'chronix_ignore' | 'gitignore';

export interface IgnorePolicy {
  check(relativePosixPath: string, isDirectory: boolean): IgnoreReason | null;
}

function normalizeForIgnore(relativePosixPath: string, isDirectory: boolean): string {
  const trimmed = relativePosixPath.replace(/^\/+/, '').replace(/\/+$/, '');
  if (!trimmed) {
    return '';
  }
  return isDirectory ? `${trimmed}/` : trimmed;
}

function readIgnoreFileIfExists(filePath: string): string | null {
  try {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      return null;
    }
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

export function loadWorkspaceIgnorePolicy(canonicalRoot: string): IgnorePolicy {
  const secretMatcher: Ignore = createIgnore().add([...DEFAULT_SECRET_PATTERNS]);
  const chronixMatcher: Ignore = createIgnore().add([...DEFAULT_CHRONIX_IGNORES]);
  const gitignoreMatcher: Ignore = createIgnore();

  const chronixIgnoreContent = readIgnoreFileIfExists(
    path.join(canonicalRoot, '.chronixignore'),
  );
  if (chronixIgnoreContent) {
    chronixMatcher.add(chronixIgnoreContent);
  }

  const gitignoreContent = readIgnoreFileIfExists(
    path.join(canonicalRoot, '.gitignore'),
  );
  if (gitignoreContent) {
    gitignoreMatcher.add(gitignoreContent);
  }

  return {
    check(relativePosixPath: string, isDirectory: boolean): IgnoreReason | null {
      const target = normalizeForIgnore(relativePosixPath, isDirectory);
      if (!target) {
        return null;
      }

      // Check every ancestor directory too so files inside an ignored/secret dir are caught
      if (secretMatcher.ignores(target)) {
        return 'secret_excluded';
      }
      if (chronixMatcher.ignores(target)) {
        return 'chronix_ignore';
      }
      if (gitignoreMatcher.ignores(target)) {
        return 'gitignore';
      }
      return null;
    },
  };
}
