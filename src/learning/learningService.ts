import type Database from 'better-sqlite3';
import type { AuditLogger } from '../audit/auditLogger.js';
import { createId, nowRuntimeTimestamp } from '../utils/runtime.js';

export interface LearningRecord {
  id: string;
  owner_id: string;
  concept_key: string;
  title: string;
  content: string;
  tags: string[];
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

interface LearningRow {
  id: string;
  owner_id: string;
  concept_key: string;
  title: string;
  content: string;
  tags_json: string;
  metadata_json: string;
  created_at: string;
  updated_at: string;
}

function rowToLearningRecord(row: LearningRow): LearningRecord {
  return {
    id: row.id,
    owner_id: row.owner_id,
    concept_key: row.concept_key,
    title: row.title,
    content: row.content,
    tags: JSON.parse(row.tags_json) as string[],
    metadata: JSON.parse(row.metadata_json) as Record<string, unknown>,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export class LearningService {
  private readonly db: Database.Database;
  private readonly audit: AuditLogger | undefined;
  private readonly timezone: string;

  constructor(deps: {
    db: Database.Database;
    audit?: AuditLogger;
    timezone?: string;
  }) {
    this.db = deps.db;
    this.audit = deps.audit;
    this.timezone = deps.timezone || 'UTC';
  }

  saveConcept(input: {
    conceptKey: string;
    title: string;
    content: string;
    tags?: string[];
    metadata?: Record<string, unknown>;
    ownerId?: string;
    traceId?: string;
  }): LearningRecord {
    const id = createId('mem');
    const ownerId = input.ownerId ?? 'local_user';
    const ts = nowRuntimeTimestamp(this.timezone).utc;
    const tags = Array.from(new Set((input.tags ?? []).map((t) => t.trim()).filter(Boolean)));
    const metadata = input.metadata ?? {};

    this.db
      .prepare(
        `INSERT INTO learning_records (
          id, owner_id, concept_key, title, content, tags_json, metadata_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        ownerId,
        input.conceptKey.trim(),
        input.title.trim(),
        input.content,
        JSON.stringify(tags),
        JSON.stringify(metadata),
        ts,
        ts,
      );

    this.audit?.append({
      trace_id: input.traceId ?? createId('task'),
      actor: { type: 'user', id: ownerId },
      action: 'memory.write',
      target: id,
      outcome: 'allowed',
      details: { concept_key: input.conceptKey.trim(), tags_count: tags.length },
    });

    return this.getById(id, ownerId)!;
  }

  getById(id: string, ownerId = 'local_user'): LearningRecord | null {
    const row = this.db
      .prepare('SELECT * FROM learning_records WHERE id = ? AND owner_id = ?')
      .get(id, ownerId) as LearningRow | undefined;
    return row ? rowToLearningRecord(row) : null;
  }

  retrieveConcepts(
    query: string,
    ownerId = 'local_user',
    limit = 10,
  ): LearningRecord[] {
    const tokens = query
      .toLowerCase()
      .split(/[^a-z0-9_.-]+/)
      .filter((t) => t.length >= 2);

    const rows = this.db
      .prepare('SELECT * FROM learning_records WHERE owner_id = ? ORDER BY created_at DESC LIMIT 200')
      .all(ownerId) as LearningRow[];

    const records = rows.map(rowToLearningRecord);
    if (tokens.length === 0) {
      return records.slice(0, limit);
    }

    const scored = records
      .map((rec) => {
        const hay = `${rec.concept_key} ${rec.title} ${rec.content} ${rec.tags.join(' ')}`.toLowerCase();
        let score = 0;
        for (const tok of tokens) {
          if (rec.concept_key.toLowerCase().includes(tok)) score += 3;
          if (rec.title.toLowerCase().includes(tok)) score += 2;
          if (hay.includes(tok)) score += 1;
        }
        return { rec, score };
      })
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score);

    return scored.slice(0, limit).map((e) => e.rec);
  }
}
