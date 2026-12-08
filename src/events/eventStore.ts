import { EventEmitter } from 'node:events';
import type Database from 'better-sqlite3';
import type { ContractValidator } from '../contracts/validator.js';
import type { StreamEvent } from '../types/contracts.js';
import {
  SCHEMA_VERSION,
  createId,
  nowRuntimeTimestamp,
} from '../utils/runtime.js';

export interface PublishEventInput {
  event_type: StreamEvent['event_type'];
  conversation_id: string;
  run_id: string;
  task_id?: string;
  plan_id?: string;
  trace_id?: string;
  payload: Record<string, unknown>;
}

export class DurableEventStore {
  private readonly db: Database.Database;
  private readonly validator: ContractValidator | undefined;
  private readonly emitter = new EventEmitter();
  private readonly timezone: string;
  private readonly maxEventBytes: number;

  constructor(
    db: Database.Database,
    validator?: ContractValidator,
    timezone?: string,
    maxEventBytes = 256 * 1024,
  ) {
    this.db = db;
    this.validator = validator;
    this.timezone = timezone || 'UTC';
    this.maxEventBytes = maxEventBytes;
    this.emitter.setMaxListeners(100);
  }

  publish(input: PublishEventInput): StreamEvent {
    const ts = nowRuntimeTimestamp(this.timezone);
    const eventId = createId('ev');

    const tx = this.db.transaction((): StreamEvent => {
      const countRow = this.db
        .prepare('SELECT COUNT(*) as cnt FROM run_events WHERE run_id = ?')
        .get(input.run_id) as { cnt: number };

      const event: StreamEvent = {
        schema_version: SCHEMA_VERSION,
        event_id: eventId,
        seq: countRow.cnt + 1,
        event_type: input.event_type,
        timestamp: ts.utc,
        conversation_id: input.conversation_id,
        run_id: input.run_id,
        ...(input.task_id ? { task_id: input.task_id } : {}),
        ...(input.plan_id ? { plan_id: input.plan_id } : {}),
        ...(input.trace_id ? { trace_id: input.trace_id } : {}),
        payload: input.payload,
      };

      const serialized = JSON.stringify(event);
      if (Buffer.byteLength(serialized, 'utf8') > this.maxEventBytes) {
        throw new Error(
          `Stream event (${input.event_type}) exceeds max event size (${this.maxEventBytes} bytes)`,
        );
      }

      if (this.validator) {
        const check = this.validator.validate('stream-event.schema.json', event);
        if (!check.valid) {
          throw new Error(
            `Invalid stream event (${input.event_type}): ${check.errors.join('; ')}`,
          );
        }
      }

      this.db
        .prepare(
          `INSERT INTO run_events (
            event_id, run_id, conversation_id, event_type, timestamp, event_json
          ) VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          event.event_id,
          input.run_id,
          input.conversation_id,
          event.event_type,
          event.timestamp,
          JSON.stringify(event),
        );

      return event;
    });

    const persisted = tx();
    this.emitter.emit(input.run_id, persisted);
    return persisted;
  }

  listEvents(runId: string, afterEventId?: string): StreamEvent[] {
    if (afterEventId) {
      const anchor = this.db
        .prepare('SELECT seq FROM run_events WHERE run_id = ? AND event_id = ?')
        .get(runId, afterEventId) as { seq: number } | undefined;

      if (anchor) {
        const rows = this.db
          .prepare(
            'SELECT event_json FROM run_events WHERE run_id = ? AND seq > ? ORDER BY seq ASC',
          )
          .all(runId, anchor.seq) as Array<{ event_json: string }>;
        return rows.map((r) => JSON.parse(r.event_json) as StreamEvent);
      }
    }

    const rows = this.db
      .prepare('SELECT event_json FROM run_events WHERE run_id = ? ORDER BY seq ASC')
      .all(runId) as Array<{ event_json: string }>;
    return rows.map((r) => JSON.parse(r.event_json) as StreamEvent);
  }

  subscribe(runId: string, listener: (event: StreamEvent) => void): () => void {
    this.emitter.on(runId, listener);
    return () => {
      this.emitter.off(runId, listener);
    };
  }
}
