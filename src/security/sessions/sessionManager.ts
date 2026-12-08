import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { createId } from '../../utils/runtime.js';
import type { Permission } from '../authorization/rbac.js';

export const DEFAULT_USER_PERMISSIONS: Permission[] = [
  'workspace:read',
  'workspace:index',
  'conversation:read',
  'conversation:write',
  'run:create',
  'run:cancel',
  'research:read',
  'evaluation:read',
  'credential:manage',
];

export interface AuthPrincipal {
  user_id: string;
  session_id: string;
  role: string;
  permissions: Permission[];
}

export class AuthenticationError extends Error {
  readonly statusCode = 401;
  constructor(message: string) {
    super(message);
    this.name = 'AuthenticationError';
  }
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, expectedHex] = stored.split(':');
  if (!salt || !expectedHex) return false;
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

export class SessionManager {
  private readonly db: Database.Database;
  private readonly sessionSecret: string;
  private readonly ttlMs: number;

  constructor(
    db: Database.Database,
    sessionSecret: string,
    ttlMs = 24 * 60 * 60 * 1000,
  ) {
    this.db = db;
    this.sessionSecret = sessionSecret;
    this.ttlMs = ttlMs;
  }

  private hashToken(token: string): string {
    return crypto
      .createHmac('sha256', this.sessionSecret)
      .update(token)
      .digest('hex');
  }

  registerUser(input: {
    email: string;
    password: string;
    role?: string;
    permissions?: Permission[];
  }): { user_id: string; email: string } {
    const email = input.email.trim().toLowerCase();
    if (!email || !email.includes('@')) {
      throw new Error('Valid email is required');
    }
    if (!input.password || input.password.length < 8) {
      throw new Error('Password must be at least 8 characters');
    }
    const userId = `usr_${createId('ws').slice(3)}`;
    const now = new Date().toISOString();
    const perms = input.permissions ?? DEFAULT_USER_PERMISSIONS;

    this.db
      .prepare(
        `INSERT INTO users (user_id, email, password_hash, role, permissions_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        userId,
        email,
        hashPassword(input.password),
        input.role ?? 'user',
        JSON.stringify(perms),
        now,
      );

    return { user_id: userId, email };
  }

  login(input: { email: string; password: string }): {
    token: string;
    session_id: string;
    user_id: string;
    expires_at: string;
  } {
    const email = input.email.trim().toLowerCase();
    const user = this.db
      .prepare('SELECT * FROM users WHERE email = ?')
      .get(email) as
      | { user_id: string; password_hash: string }
      | undefined;

    if (!user || !verifyPassword(input.password, user.password_hash)) {
      throw new AuthenticationError('Invalid email or password');
    }

    return this.issueSession(user.user_id);
  }

  private issueSession(userId: string, rotatedFrom?: string): {
    token: string;
    session_id: string;
    user_id: string;
    expires_at: string;
  } {
    const token = crypto.randomBytes(32).toString('hex');
    const sessionId = `sess_${createId('ws').slice(3)}`;
    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + this.ttlMs).toISOString();

    this.db
      .prepare(
        `INSERT INTO sessions (session_id, user_id, token_hash, expires_at, rotated_from, revoked_at, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        sessionId,
        userId,
        this.hashToken(token),
        expiresAt,
        rotatedFrom ?? null,
        createdAt,
      );

    return { token, session_id: sessionId, user_id: userId, expires_at: expiresAt };
  }

  validateSession(token: string): AuthPrincipal {
    const tokenHash = this.hashToken(token);
    const row = this.db
      .prepare(
        `SELECT s.session_id, s.user_id, s.expires_at, s.revoked_at, u.role, u.permissions_json
         FROM sessions s
         JOIN users u ON u.user_id = s.user_id
         WHERE s.token_hash = ?`,
      )
      .get(tokenHash) as
      | {
          session_id: string;
          user_id: string;
          expires_at: string;
          revoked_at: string | null;
          role: string;
          permissions_json: string;
        }
      | undefined;

    if (!row) {
      throw new AuthenticationError('Invalid session token');
    }
    if (row.revoked_at) {
      throw new AuthenticationError('Session has been revoked');
    }
    if (Date.parse(row.expires_at) <= Date.now()) {
      throw new AuthenticationError('Session has expired');
    }

    return {
      user_id: row.user_id,
      session_id: row.session_id,
      role: row.role,
      permissions: JSON.parse(row.permissions_json) as Permission[],
    };
  }

  rotateSession(oldToken: string): {
    token: string;
    session_id: string;
    user_id: string;
    expires_at: string;
  } {
    const principal = this.validateSession(oldToken);
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE sessions SET revoked_at = ? WHERE session_id = ?')
      .run(now, principal.session_id);
    return this.issueSession(principal.user_id, principal.session_id);
  }

  logout(token: string): void {
    const tokenHash = this.hashToken(token);
    this.db
      .prepare('UPDATE sessions SET revoked_at = ? WHERE token_hash = ?')
      .run(new Date().toISOString(), tokenHash);
  }

  static buildSessionCookie(token: string, isProduction: boolean): string {
    const parts = [
      `chronix_session=${token}`,
      'HttpOnly',
      'SameSite=Lax',
      'Path=/',
    ];
    if (isProduction) {
      parts.push('Secure');
    }
    return parts.join('; ');
  }
}
