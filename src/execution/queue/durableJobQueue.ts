import type Database from 'better-sqlite3';
import { createId } from '../../utils/runtime.js';

export type JobStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'RETRY_WAIT'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCEL_REQUESTED'
  | 'CANCELLED'
  | 'TIMED_OUT'
  | 'INTERRUPTED';

export interface DurableJob {
  job_id: string;
  idempotency_key: string | null;
  tenant_id: string;
  conversation_id: string;
  run_id: string;
  status: JobStatus;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
  worker_id: string | null;
  lease_expires_at: string | null;
  next_run_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

interface JobRow {
  job_id: string;
  idempotency_key: string | null;
  tenant_id: string;
  conversation_id: string;
  run_id: string;
  status: string;
  payload_json: string;
  attempts: number;
  max_attempts: number;
  worker_id: string | null;
  lease_expires_at: string | null;
  next_run_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

function rowToJob(row: JobRow): DurableJob {
  return {
    job_id: row.job_id,
    idempotency_key: row.idempotency_key,
    tenant_id: row.tenant_id,
    conversation_id: row.conversation_id,
    run_id: row.run_id,
    status: row.status as JobStatus,
    payload: JSON.parse(row.payload_json) as Record<string, unknown>,
    attempts: row.attempts,
    max_attempts: row.max_attempts,
    worker_id: row.worker_id,
    lease_expires_at: row.lease_expires_at,
    next_run_at: row.next_run_at,
    last_error: row.last_error,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export class DurableJobQueue {
  private readonly db: Database.Database;
  private readonly leaseDurationMs: number;
  private readonly backoffBaseMs: number;

  constructor(
    db: Database.Database,
    options: { leaseDurationMs?: number; backoffBaseMs?: number } = {},
  ) {
    this.db = db;
    this.leaseDurationMs = options.leaseDurationMs ?? 30_000;
    this.backoffBaseMs = options.backoffBaseMs ?? 500;
  }

  enqueue(input: {
    tenant_id: string;
    conversation_id: string;
    run_id: string;
    payload: Record<string, unknown>;
    idempotency_key?: string;
    max_attempts?: number;
  }): DurableJob {
    if (input.idempotency_key) {
      const existing = this.db
        .prepare('SELECT * FROM jobs WHERE idempotency_key = ?')
        .get(input.idempotency_key) as JobRow | undefined;
      if (existing) return rowToJob(existing);
    }

    const jobId = `job_${createId('task').slice(5)}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO jobs (
          job_id, idempotency_key, tenant_id, conversation_id, run_id, status,
          payload_json, attempts, max_attempts, worker_id, lease_expires_at,
          next_run_at, last_error, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'QUEUED', ?, 0, ?, NULL, NULL, ?, NULL, ?, ?)`,
      )
      .run(
        jobId,
        input.idempotency_key ?? null,
        input.tenant_id,
        input.conversation_id,
        input.run_id,
        JSON.stringify(input.payload),
        input.max_attempts ?? 3,
        now,
        now,
        now,
      );

    return this.getJob(jobId)!;
  }

  getJob(jobId: string): DurableJob | null {
    const row = this.db
      .prepare('SELECT * FROM jobs WHERE job_id = ?')
      .get(jobId) as JobRow | undefined;
    return row ? rowToJob(row) : null;
  }

  /**
   * Atomically claims the next eligible job for `workerId`.
   * Two competing workers cannot claim the same job.
   */
  claimNext(workerId: string, nowMs = Date.now()): DurableJob | null {
    const nowIso = new Date(nowMs).toISOString();
    const leaseExpires = new Date(nowMs + this.leaseDurationMs).toISOString();

    const tx = this.db.transaction((): DurableJob | null => {
      const candidate = this.db
        .prepare(
          `SELECT * FROM jobs
           WHERE status IN ('QUEUED', 'RETRY_WAIT')
             AND (next_run_at IS NULL OR next_run_at <= ?)
           ORDER BY created_at ASC
           LIMIT 1`,
        )
        .get(nowIso) as JobRow | undefined;

      if (!candidate) return null;

      const res = this.db
        .prepare(
          `UPDATE jobs
           SET status = 'RUNNING',
               worker_id = ?,
               lease_expires_at = ?,
               attempts = attempts + 1,
               updated_at = ?
           WHERE job_id = ? AND status IN ('QUEUED', 'RETRY_WAIT')`,
        )
        .run(workerId, leaseExpires, nowIso, candidate.job_id);

      if (res.changes === 0) return null;
      return this.getJob(candidate.job_id);
    });

    return tx();
  }

  heartbeat(jobId: string, workerId: string, nowMs = Date.now()): boolean {
    const nowIso = new Date(nowMs).toISOString();
    const leaseExpires = new Date(nowMs + this.leaseDurationMs).toISOString();
    const res = this.db
      .prepare(
        `UPDATE jobs
         SET lease_expires_at = ?, updated_at = ?
         WHERE job_id = ? AND worker_id = ? AND status = 'RUNNING'`,
      )
      .run(leaseExpires, nowIso, jobId, workerId);
    return res.changes > 0;
  }

  complete(jobId: string, workerId: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE jobs
         SET status = 'COMPLETED', worker_id = ?, lease_expires_at = NULL, updated_at = ?
         WHERE job_id = ? AND status IN ('RUNNING', 'CANCEL_REQUESTED')`,
      )
      .run(workerId, now, jobId);
  }

  requestCancel(jobId: string): DurableJob | null {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE jobs
         SET status = CASE
           WHEN status IN ('QUEUED', 'RETRY_WAIT') THEN 'CANCELLED'
           WHEN status = 'RUNNING' THEN 'CANCEL_REQUESTED'
           ELSE status
         END,
         updated_at = ?
         WHERE job_id = ?`,
      )
      .run(now, jobId);
    return this.getJob(jobId);
  }

  markCancelled(jobId: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE jobs SET status = 'CANCELLED', lease_expires_at = NULL, updated_at = ? WHERE job_id = ?`,
      )
      .run(now, jobId);
  }

  failOrRetry(
    jobId: string,
    error: string,
    retryable: boolean,
    nowMs = Date.now(),
  ): DurableJob | null {
    const job = this.getJob(jobId);
    if (!job) return null;
    const nowIso = new Date(nowMs).toISOString();

    if (retryable && job.attempts < job.max_attempts) {
      const jitter = Math.floor(Math.random() * 50);
      const delay = this.backoffBaseMs * 2 ** (job.attempts - 1) + jitter;
      const nextRunAt = new Date(nowMs + delay).toISOString();
      this.db
        .prepare(
          `UPDATE jobs
           SET status = 'RETRY_WAIT', worker_id = NULL, lease_expires_at = NULL,
               next_run_at = ?, last_error = ?, updated_at = ?
           WHERE job_id = ?`,
        )
        .run(nextRunAt, error, nowIso, jobId);
      return this.getJob(jobId);
    }

    // Move to dead-letter queue
    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE jobs
           SET status = 'FAILED', worker_id = NULL, lease_expires_at = NULL,
               last_error = ?, updated_at = ?
           WHERE job_id = ?`,
        )
        .run(error, nowIso, jobId);

      this.db
        .prepare(
          `INSERT OR REPLACE INTO dead_letter_jobs (job_id, tenant_id, run_id, payload_json, error, failed_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          job.job_id,
          job.tenant_id,
          job.run_id,
          JSON.stringify(job.payload),
          error,
          nowIso,
        );
    });
    tx();
    return this.getJob(jobId);
  }

  /**
   * Recovers abandoned jobs whose worker leases have expired.
   */
  recoverAbandonedJobs(nowMs = Date.now()): DurableJob[] {
    const nowIso = new Date(nowMs).toISOString();
    const expired = this.db
      .prepare(
        `SELECT * FROM jobs
         WHERE status IN ('RUNNING', 'CANCEL_REQUESTED')
           AND lease_expires_at IS NOT NULL
           AND lease_expires_at <= ?`,
      )
      .all(nowIso) as JobRow[];

    const recovered: DurableJob[] = [];
    for (const row of expired) {
      if (row.status === 'CANCEL_REQUESTED') {
        this.markCancelled(row.job_id);
      } else {
        const updated = this.failOrRetry(
          row.job_id,
          'Worker lease expired; recovered for retry',
          true,
          nowMs,
        );
        if (updated) recovered.push(updated);
      }
    }
    return recovered;
  }

  listDeadLetters(): Array<{ job_id: string; run_id: string; error: string; failed_at: string }> {
    return this.db
      .prepare('SELECT job_id, run_id, error, failed_at FROM dead_letter_jobs ORDER BY failed_at DESC')
      .all() as Array<{ job_id: string; run_id: string; error: string; failed_at: string }>;
  }
}
