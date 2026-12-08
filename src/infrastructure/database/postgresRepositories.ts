import type {
  Conversation,
  ConversationMessage,
  EvaluationReport,
  GitHubResearchReport,
  OrchestrationRun,
  StreamEvent,
} from '../../types/contracts.js';
import type { PostgresQueryRunner } from './postgresAdapter.js';
import type {
  ConversationRepository,
  EvaluationRepository,
  EventRepository,
  HostedUserRecord,
  ResearchRepository,
  RunRepository,
  UserRepository,
} from './repositoryInterfaces.js';

export class PostgresUserRepository implements UserRepository {
  constructor(private readonly db: PostgresQueryRunner) {}

  async create(user: HostedUserRecord): Promise<HostedUserRecord> {
    await this.db.query(
      `INSERT INTO users (user_id, email, password_hash, role, permissions_json, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        user.user_id,
        user.email,
        user.password_hash,
        user.role,
        JSON.stringify(user.permissions),
        user.created_at,
      ],
    );
    return user;
  }

  async findByEmail(email: string): Promise<HostedUserRecord | null> {
    const res = await this.db.query<{
      user_id: string;
      email: string;
      password_hash: string;
      role: string;
      permissions_json: string;
      created_at: string;
    }>('SELECT * FROM users WHERE email = $1', [email.toLowerCase()]);
    const r = res.rows[0];
    if (!r) return null;
    return {
      user_id: r.user_id,
      email: r.email,
      password_hash: r.password_hash,
      role: r.role,
      permissions: JSON.parse(r.permissions_json) as string[],
      created_at: r.created_at,
    };
  }

  async findById(userId: string): Promise<HostedUserRecord | null> {
    const res = await this.db.query<{
      user_id: string;
      email: string;
      password_hash: string;
      role: string;
      permissions_json: string;
      created_at: string;
    }>('SELECT * FROM users WHERE user_id = $1', [userId]);
    const r = res.rows[0];
    if (!r) return null;
    return {
      user_id: r.user_id,
      email: r.email,
      password_hash: r.password_hash,
      role: r.role,
      permissions: JSON.parse(r.permissions_json) as string[],
      created_at: r.created_at,
    };
  }
}

export class PostgresConversationRepository implements ConversationRepository {
  constructor(private readonly db: PostgresQueryRunner) {}

  async create(
    conv: Conversation & { owner_id: string },
  ): Promise<Conversation & { owner_id: string }> {
    await this.db.query(
      `INSERT INTO conversations (id, owner_id, title, workspace_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        conv.id,
        conv.owner_id,
        conv.title,
        conv.workspace_id,
        conv.created_at,
        conv.updated_at,
      ],
    );
    return conv;
  }

  async listByOwner(ownerId: string): Promise<Array<Conversation & { owner_id: string }>> {
    const res = await this.db.query<{
      id: string;
      owner_id: string;
      title: string;
      workspace_id: string | null;
      created_at: string;
      updated_at: string;
    }>('SELECT * FROM conversations WHERE owner_id = $1 ORDER BY updated_at DESC', [
      ownerId,
    ]);
    return res.rows.map((r) => ({
      schema_version: '1.0.0',
      ...r,
    }));
  }

  async getById(
    id: string,
    ownerId: string,
  ): Promise<(Conversation & { owner_id: string }) | null> {
    const res = await this.db.query<{
      id: string;
      owner_id: string;
      title: string;
      workspace_id: string | null;
      created_at: string;
      updated_at: string;
    }>('SELECT * FROM conversations WHERE id = $1 AND owner_id = $2', [
      id,
      ownerId,
    ]);
    const r = res.rows[0];
    return r ? { schema_version: '1.0.0', ...r } : null;
  }

  async appendMessage(
    conversationId: string,
    ownerId: string,
    msg: ConversationMessage,
  ): Promise<ConversationMessage> {
    return this.db.transaction(async (tx) => {
      const convRes = await tx.query<{ id: string }>(
        'SELECT id FROM conversations WHERE id = $1 AND owner_id = $2',
        [conversationId, ownerId],
      );
      if (convRes.rows.length === 0) {
        throw new Error(`Conversation not found or unauthorized: ${conversationId}`);
      }
      const seqRes = await tx.query<{ max_seq: number | null }>(
        'SELECT MAX(seq) as max_seq FROM messages WHERE conversation_id = $1',
        [conversationId],
      );
      const nextSeq = Number(seqRes.rows[0]?.max_seq ?? 0) + 1;
      await tx.query(
        `INSERT INTO messages (id, seq, conversation_id, owner_id, role, content, metadata_json, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          msg.id,
          nextSeq,
          conversationId,
          ownerId,
          msg.role,
          msg.content,
          JSON.stringify(msg.metadata),
          msg.created_at,
        ],
      );
      await tx.query('UPDATE conversations SET updated_at = $1 WHERE id = $2', [
        msg.created_at,
        conversationId,
      ]);
      return msg;
    });
  }

  async listMessages(
    conversationId: string,
    ownerId: string,
  ): Promise<ConversationMessage[]> {
    const res = await this.db.query<{
      id: string;
      conversation_id: string;
      role: 'user' | 'assistant';
      content: string;
      metadata_json: string;
      created_at: string;
    }>(
      'SELECT * FROM messages WHERE conversation_id = $1 AND owner_id = $2 ORDER BY seq ASC',
      [conversationId, ownerId],
    );
    return res.rows.map((r) => ({
      schema_version: '1.0.0',
      id: r.id,
      conversation_id: r.conversation_id,
      role: r.role,
      content: r.content,
      metadata: JSON.parse(r.metadata_json) as Record<string, unknown>,
      created_at: r.created_at,
    }));
  }
}

export class PostgresRunRepository implements RunRepository {
  constructor(private readonly db: PostgresQueryRunner) {}

  async create(run: OrchestrationRun & { owner_id: string }): Promise<OrchestrationRun> {
    await this.db.query(
      `INSERT INTO runs (
        run_id, conversation_id, owner_id, workspace_id, plan_id, status,
        user_request, error, state_json, created_at, updated_at, completed_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        run.run_id,
        run.conversation_id,
        run.owner_id,
        run.workspace_id ?? null,
        run.plan_id ?? null,
        run.status,
        run.user_request,
        run.error ?? null,
        JSON.stringify(run.state ?? {}),
        run.created_at,
        run.updated_at,
        run.completed_at ?? null,
      ],
    );
    return run;
  }

  async getById(runId: string, ownerId: string): Promise<OrchestrationRun | null> {
    const res = await this.db.query<{
      run_id: string;
      conversation_id: string;
      workspace_id: string | null;
      plan_id: string | null;
      status: OrchestrationRun['status'];
      user_request: string;
      error: string | null;
      state_json: string;
      created_at: string;
      updated_at: string;
      completed_at: string | null;
    }>('SELECT * FROM runs WHERE run_id = $1 AND owner_id = $2', [runId, ownerId]);
    const r = res.rows[0];
    if (!r) return null;
    return {
      schema_version: '1.0.0',
      ...r,
      state: JSON.parse(r.state_json) as Record<string, unknown>,
    };
  }

  async updateStatus(
    runId: string,
    ownerId: string,
    status: OrchestrationRun['status'],
    error?: string | null,
  ): Promise<void> {
    await this.db.query(
      'UPDATE runs SET status = $1, error = $2, updated_at = $3 WHERE run_id = $4 AND owner_id = $5',
      [status, error ?? null, new Date().toISOString(), runId, ownerId],
    );
  }
}

export class PostgresEventRepository implements EventRepository {
  constructor(private readonly db: PostgresQueryRunner) {}

  async append(event: StreamEvent & { owner_id: string }): Promise<StreamEvent> {
    await this.db.query(
      `INSERT INTO run_events (
        seq, event_id, run_id, conversation_id, owner_id, event_type, timestamp, event_json
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        event.seq ?? 1,
        event.event_id,
        event.run_id ?? '',
        event.conversation_id,
        event.owner_id,
        event.event_type,
        event.timestamp,
        JSON.stringify(event),
      ],
    );
    return event;
  }

  async listAfter(
    runId: string,
    ownerId: string,
    afterEventId?: string,
  ): Promise<StreamEvent[]> {
    let minSeq = 0;
    if (afterEventId) {
      const anchor = await this.db.query<{ seq: number }>(
        'SELECT seq FROM run_events WHERE run_id = $1 AND owner_id = $2 AND event_id = $3',
        [runId, ownerId, afterEventId],
      );
      if (anchor.rows[0]) {
        minSeq = anchor.rows[0].seq;
      }
    }
    const res = await this.db.query<{ event_json: string }>(
      'SELECT event_json FROM run_events WHERE run_id = $1 AND owner_id = $2 AND seq > $3 ORDER BY seq ASC',
      [runId, ownerId, minSeq],
    );
    return res.rows.map((r) => JSON.parse(r.event_json) as StreamEvent);
  }
}

export class PostgresResearchRepository implements ResearchRepository {
  constructor(private readonly db: PostgresQueryRunner) {}

  async save(report: GitHubResearchReport & { owner_id: string }): Promise<void> {
    await this.db.query(
      `INSERT INTO research_reports (
        report_id, owner_id, conversation_id, run_id, query, searched_at, report_json, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        report.report_id,
        report.owner_id,
        report.conversation_id ?? null,
        report.run_id ?? null,
        report.query,
        report.searched_at,
        JSON.stringify(report),
        report.searched_at,
      ],
    );
  }

  async getById(reportId: string, ownerId: string): Promise<GitHubResearchReport | null> {
    const res = await this.db.query<{ report_json: string }>(
      'SELECT report_json FROM research_reports WHERE report_id = $1 AND owner_id = $2',
      [reportId, ownerId],
    );
    return res.rows[0]
      ? (JSON.parse(res.rows[0].report_json) as GitHubResearchReport)
      : null;
  }
}

export class PostgresEvaluationRepository implements EvaluationRepository {
  constructor(private readonly db: PostgresQueryRunner) {}

  async save(report: EvaluationReport & { owner_id: string }): Promise<void> {
    await this.db.query(
      `INSERT INTO evaluation_reports (
        evaluation_id, owner_id, conversation_id, run_id, dataset_version,
        algorithm_version, passed, report_json, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        report.evaluation_id,
        report.owner_id,
        report.conversation_id ?? null,
        report.run_id ?? null,
        report.dataset_version,
        report.algorithm_version,
        report.passed,
        JSON.stringify(report),
        report.created_at,
      ],
    );
  }

  async getById(evaluationId: string, ownerId: string): Promise<EvaluationReport | null> {
    const res = await this.db.query<{ report_json: string }>(
      'SELECT report_json FROM evaluation_reports WHERE evaluation_id = $1 AND owner_id = $2',
      [evaluationId, ownerId],
    );
    return res.rows[0]
      ? (JSON.parse(res.rows[0].report_json) as EvaluationReport)
      : null;
  }
}
