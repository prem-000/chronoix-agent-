import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  type AuditAction,
  type AuditActor,
  type AuditEvent,
  type AuditOutcome,
} from '../types/contracts.js';
import {
  SCHEMA_VERSION,
  createId,
  nowRuntimeTimestamp,
} from '../utils/runtime.js';

export interface AuditVerifyResult {
  valid: boolean;
  total_events: number;
  last_hash: string;
  broken_at_seq?: number;
  reason?: string;
}

export const GENESIS_HASH = '0'.repeat(64);

const SECRET_PATTERNS: RegExp[] = [
  /ghp_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /sk-[A-Za-z0-9]{20,}/g,
  /Bearer\s+[A-Za-z0-9._-]{16,}/gi,
  /-----BEGIN\s+(?:RSA\s+|EC\s+|OPENSSH\s+)?PRIVATE\s+KEY-----/g,
];

function redactString(value: string): string {
  let out = value;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, '[REDACTED]');
  }
  return out;
}

function redactDetails(obj: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(obj)) {
    const lowerKey = key.toLowerCase();
    if (
      lowerKey.includes('secret') ||
      lowerKey.includes('token') ||
      lowerKey.includes('password') ||
      lowerKey.includes('apikey') ||
      lowerKey.includes('api_key')
    ) {
      result[key] = '[REDACTED]';
      continue;
    }
    if (typeof val === 'string') {
      result[key] = redactString(val);
    } else if (val && typeof val === 'object' && !Array.isArray(val)) {
      result[key] = redactDetails(val as Record<string, unknown>);
    } else {
      result[key] = val;
    }
  }
  return result;
}

export interface AppendAuditInput {
  trace_id: string;
  actor: AuditActor;
  action: AuditAction;
  target: string;
  outcome: AuditOutcome;
  details?: Record<string, unknown>;
}

export interface AuditQueryFilters {
  action?: AuditAction;
  outcome?: AuditOutcome;
  trace_id?: string;
  target?: string;
  limit?: number;
  cursor?: number;
}

interface AuditRow {
  seq: number;
  id: string;
  schema_version: string;
  timestamp_utc: string;
  timestamp_local: string;
  timezone: string;
  trace_id: string;
  actor_type: string;
  actor_id: string;
  action: string;
  target: string;
  outcome: string;
  details_json: string;
  prev_hash: string;
  hash: string;
}

export function computeAuditHash(payload: {
  id: string;
  schema_version: string;
  timestamp_utc: string;
  timestamp_local: string;
  timezone: string;
  trace_id: string;
  actor_type: string;
  actor_id: string;
  action: string;
  target: string;
  outcome: string;
  details_json: string;
  prev_hash: string;
}): string {
  const canonical = JSON.stringify([
    payload.id,
    payload.schema_version,
    payload.timestamp_utc,
    payload.timestamp_local,
    payload.timezone,
    payload.trace_id,
    payload.actor_type,
    payload.actor_id,
    payload.action,
    payload.target,
    payload.outcome,
    payload.details_json,
    payload.prev_hash,
  ]);
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function rowToEvent(row: AuditRow): AuditEvent {
  return {
    seq: row.seq,
    id: row.id,
    schema_version: row.schema_version,
    timestamp_utc: row.timestamp_utc,
    timestamp_local: row.timestamp_local,
    timezone: row.timezone,
    trace_id: row.trace_id,
    actor: {
      type: row.actor_type as AuditActor['type'],
      id: row.actor_id,
    },
    action: row.action as AuditAction,
    target: row.target,
    outcome: row.outcome as AuditOutcome,
    details: JSON.parse(row.details_json) as Record<string, unknown>,
    prev_hash: row.prev_hash,
    hash: row.hash,
  };
}

export class AuditLogger {
  private readonly db: Database.Database;
  private readonly timezone: string;

  constructor(db: Database.Database, timezone?: string) {
    this.db = db;
    this.timezone = timezone || 'UTC';
  }

  append(input: AppendAuditInput): AuditEvent {
    const ts = nowRuntimeTimestamp(this.timezone);
    const id = createId('aud');
    const redactedDetails = redactDetails(input.details ?? {});
    const detailsJson = JSON.stringify(redactedDetails);

    const insertTx = this.db.transaction((): AuditEvent => {
      const lastRow = this.db
        .prepare('SELECT hash FROM audit_events ORDER BY seq DESC LIMIT 1')
        .get() as { hash: string } | undefined;

      const prevHash = lastRow ? lastRow.hash : GENESIS_HASH;
      const hash = computeAuditHash({
        id,
        schema_version: SCHEMA_VERSION,
        timestamp_utc: ts.utc,
        timestamp_local: ts.local,
        timezone: ts.timezone,
        trace_id: input.trace_id,
        actor_type: input.actor.type,
        actor_id: input.actor.id,
        action: input.action,
        target: redactString(input.target),
        outcome: input.outcome,
        details_json: detailsJson,
        prev_hash: prevHash,
      });

      const info = this.db
        .prepare(
          `INSERT INTO audit_events (
            id, schema_version, timestamp_utc, timestamp_local, timezone,
            trace_id, actor_type, actor_id, action, target, outcome,
            details_json, prev_hash, hash
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          SCHEMA_VERSION,
          ts.utc,
          ts.local,
          ts.timezone,
          input.trace_id,
          input.actor.type,
          input.actor.id,
          input.action,
          redactString(input.target),
          input.outcome,
          detailsJson,
          prevHash,
          hash,
        );

      return {
        seq: Number(info.lastInsertRowid),
        id,
        schema_version: SCHEMA_VERSION,
        timestamp_utc: ts.utc,
        timestamp_local: ts.local,
        timezone: ts.timezone,
        trace_id: input.trace_id,
        actor: input.actor,
        action: input.action,
        target: redactString(input.target),
        outcome: input.outcome,
        details: redactedDetails,
        prev_hash: prevHash,
        hash,
      };
    });

    return insertTx();
  }

  query(filters: AuditQueryFilters = {}): { events: AuditEvent[]; next_cursor: number | null } {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filters.action) {
      conditions.push('action = ?');
      params.push(filters.action);
    }
    if (filters.outcome) {
      conditions.push('outcome = ?');
      params.push(filters.outcome);
    }
    if (filters.trace_id) {
      conditions.push('trace_id = ?');
      params.push(filters.trace_id);
    }
    if (filters.target) {
      conditions.push('target = ?');
      params.push(filters.target);
    }
    if (filters.cursor !== undefined) {
      conditions.push('seq < ?');
      params.push(filters.cursor);
    }

    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM audit_events ${whereClause} ORDER BY seq DESC LIMIT ?`)
      .all(...params, limit + 1) as AuditRow[];

    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    const events = sliced.map(rowToEvent);
    const lastEvent = events[events.length - 1];
    const next_cursor = hasMore && lastEvent ? lastEvent.seq : null;

    return { events, next_cursor };
  }

  verifyChain(): AuditVerifyResult {
    const rows = this.db
      .prepare('SELECT * FROM audit_events ORDER BY seq ASC')
      .all() as AuditRow[];

    let expectedPrevHash = GENESIS_HASH;
    for (const row of rows) {
      if (row.prev_hash !== expectedPrevHash) {
        return {
          valid: false,
          total_events: rows.length,
          last_hash: expectedPrevHash,
          broken_at_seq: row.seq,
          reason: `prev_hash mismatch at seq ${row.seq}`,
        };
      }

      const recomputed = computeAuditHash({
        id: row.id,
        schema_version: row.schema_version,
        timestamp_utc: row.timestamp_utc,
        timestamp_local: row.timestamp_local,
        timezone: row.timezone,
        trace_id: row.trace_id,
        actor_type: row.actor_type,
        actor_id: row.actor_id,
        action: row.action,
        target: row.target,
        outcome: row.outcome,
        details_json: row.details_json,
        prev_hash: row.prev_hash,
      });

      if (row.hash !== recomputed) {
        return {
          valid: false,
          total_events: rows.length,
          last_hash: expectedPrevHash,
          broken_at_seq: row.seq,
          reason: `hash mismatch at seq ${row.seq}`,
        };
      }

      expectedPrevHash = row.hash;
    }

    return {
      valid: true,
      total_events: rows.length,
      last_hash: expectedPrevHash,
    };
  }
}
