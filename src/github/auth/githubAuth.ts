import type Database from 'better-sqlite3';
import type { AuditLogger } from '../../audit/auditLogger.js';
import { KeyRing } from '../../security/encryption/keyRing.js';
import { nowRuntimeTimestamp } from '../../utils/runtime.js';

export interface GitHubAuthStatus {
  connected: boolean;
  token_hint: string | null;
  authorized_private_repos: string[];
  connected_at: string | null;
  key_version?: string;
}

interface CredentialRow {
  id: string;
  owner_id?: string;
  encrypted_token: string;
  iv: string;
  auth_tag: string;
  key_version?: string;
  token_hint: string;
  authorized_private_repos_json: string;
  connected_at: string;
  updated_at: string;
}

export class GitHubAuthStore {
  private readonly db: Database.Database;
  private readonly keyRing: KeyRing;
  private readonly audit: AuditLogger;
  private readonly timezone: string;

  constructor(
    db: Database.Database,
    encryptionSecretOrKeyRing: string | KeyRing,
    audit: AuditLogger,
    timezone?: string,
  ) {
    this.db = db;
    this.keyRing =
      typeof encryptionSecretOrKeyRing === 'string'
        ? new KeyRing({ v1: encryptionSecretOrKeyRing }, 'v1')
        : encryptionSecretOrKeyRing;
    this.audit = audit;
    this.timezone = timezone || 'UTC';
  }

  private credIdForOwner(ownerId: string): string {
    return ownerId === 'local_user' ? 'default' : `cred_${ownerId}`;
  }

  connectToken(
    rawToken: string,
    authorizedPrivateRepos: string[] = [],
    traceId = 'task_github_auth',
    ownerId = 'local_user',
  ): GitHubAuthStatus {
    const trimmed = rawToken.trim();
    if (!trimmed || trimmed.length < 8) {
      throw new Error('GitHub token must be at least 8 characters');
    }

    const encrypted = this.keyRing.encrypt(trimmed);
    const hint = `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
    const ts = nowRuntimeTimestamp(this.timezone).utc;
    const normalizedRepos = Array.from(
      new Set(authorizedPrivateRepos.map((r) => r.trim()).filter(Boolean)),
    );
    const credId = this.credIdForOwner(ownerId);

    this.db
      .prepare(
        `INSERT INTO github_credentials (
          id, owner_id, encrypted_token, iv, auth_tag, key_version, token_hint,
          authorized_private_repos_json, connected_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          encrypted_token = excluded.encrypted_token,
          iv = excluded.iv,
          auth_tag = excluded.auth_tag,
          key_version = excluded.key_version,
          token_hint = excluded.token_hint,
          authorized_private_repos_json = excluded.authorized_private_repos_json,
          updated_at = excluded.updated_at`,
      )
      .run(
        credId,
        ownerId,
        encrypted.ciphertextHex,
        encrypted.ivHex,
        encrypted.authTagHex,
        encrypted.keyVersion,
        hint,
        JSON.stringify(normalizedRepos),
        ts,
        ts,
      );

    this.audit.append({
      trace_id: traceId,
      actor: { type: 'user', id: ownerId },
      action: 'permission.granted',
      target: 'github_api',
      outcome: 'allowed',
      details: {
        token_hint: hint,
        key_version: encrypted.keyVersion,
        authorized_private_repo_count: normalizedRepos.length,
      },
    });

    return this.getStatus(ownerId);
  }

  disconnect(traceId = 'task_github_auth', ownerId = 'local_user'): GitHubAuthStatus {
    const credId = this.credIdForOwner(ownerId);
    this.db.prepare('DELETE FROM github_credentials WHERE id = ?').run(credId);
    this.audit.append({
      trace_id: traceId,
      actor: { type: 'user', id: ownerId },
      action: 'permission.revoked',
      target: 'github_api',
      outcome: 'allowed',
      details: {},
    });
    return this.getStatus(ownerId);
  }

  getStatus(ownerId = 'local_user'): GitHubAuthStatus {
    const credId = this.credIdForOwner(ownerId);
    const row = this.db
      .prepare('SELECT * FROM github_credentials WHERE id = ?')
      .get(credId) as CredentialRow | undefined;

    if (!row) {
      const envToken = process.env.GITHUB_TOKEN?.trim();
      if (envToken && ownerId === 'local_user') {
        return {
          connected: true,
          token_hint: `${envToken.slice(0, 4)}...${envToken.slice(-4)}`,
          authorized_private_repos: [],
          connected_at: null,
          key_version: 'env',
        };
      }
      return {
        connected: false,
        token_hint: null,
        authorized_private_repos: [],
        connected_at: null,
      };
    }

    const envToken = process.env.GITHUB_TOKEN?.trim();
    if (envToken && ownerId === 'local_user') {
      return {
        connected: true,
        token_hint: `${envToken.slice(0, 4)}...${envToken.slice(-4)}`,
        authorized_private_repos: JSON.parse(row.authorized_private_repos_json) as string[],
        connected_at: row.connected_at,
        key_version: 'env',
      };
    }

    return {
      connected: true,
      token_hint: row.token_hint,
      authorized_private_repos: JSON.parse(row.authorized_private_repos_json) as string[],
      connected_at: row.connected_at,
      key_version: row.key_version ?? 'v1',
    };
  }

  getDecryptedToken(ownerId = 'local_user'): string | null {
    const envToken = process.env.GITHUB_TOKEN?.trim();
    if (envToken && ownerId === 'local_user') {
      return envToken;
    }

    const credId = this.credIdForOwner(ownerId);
    const row = this.db
      .prepare('SELECT * FROM github_credentials WHERE id = ?')
      .get(credId) as CredentialRow | undefined;

    if (!row) return null;

    return this.keyRing.decrypt({
      ciphertextHex: row.encrypted_token,
      ivHex: row.iv,
      authTagHex: row.auth_tag,
      keyVersion: row.key_version ?? 'v1',
    });
  }

  rotateCredentials(): number {
    const rows = this.db
      .prepare('SELECT * FROM github_credentials')
      .all() as CredentialRow[];
    let rotated = 0;
    const now = nowRuntimeTimestamp(this.timezone).utc;

    for (const row of rows) {
      const currentVer = row.key_version ?? 'v1';
      if (currentVer === this.keyRing.getActiveVersion()) continue;
      const reEncrypted = this.keyRing.rotate({
        ciphertextHex: row.encrypted_token,
        ivHex: row.iv,
        authTagHex: row.auth_tag,
        keyVersion: currentVer,
      });
      this.db
        .prepare(
          `UPDATE github_credentials
           SET encrypted_token = ?, iv = ?, auth_tag = ?, key_version = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          reEncrypted.ciphertextHex,
          reEncrypted.ivHex,
          reEncrypted.authTagHex,
          reEncrypted.keyVersion,
          now,
          row.id,
        );
      rotated++;
    }
    return rotated;
  }

  isPrivateRepoAuthorized(fullName: string, ownerId = 'local_user'): boolean {
    const status = this.getStatus(ownerId);
    if (!status.connected) return false;
    return status.authorized_private_repos.some(
      (r) => r.toLowerCase() === fullName.toLowerCase(),
    );
  }
}
