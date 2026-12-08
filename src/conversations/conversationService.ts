import type Database from 'better-sqlite3';
import type { ContractValidator } from '../contracts/validator.js';
import type {
  Conversation,
  ConversationMessage,
  ErrorCode,
} from '../types/contracts.js';
import {
  SCHEMA_VERSION,
  createId,
  nowRuntimeTimestamp,
} from '../utils/runtime.js';

export class ConversationError extends Error {
  readonly code: ErrorCode;
  readonly httpStatus: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: ErrorCode,
    httpStatus: number,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ConversationError';
    this.code = code;
    this.httpStatus = httpStatus;
    if (details) this.details = details;
  }
}

interface ConversationRow {
  id: string;
  title: string;
  workspace_id: string | null;
  created_at: string;
  updated_at: string;
  owner_id?: string;
}

interface MessageRow {
  id: string;
  seq: number;
  conversation_id: string;
  role: string;
  content: string;
  metadata_json: string;
  created_at: string;
}

function rowToConversation(row: ConversationRow): Conversation & { owner_id: string } {
  return {
    schema_version: SCHEMA_VERSION,
    id: row.id,
    title: row.title,
    workspace_id: row.workspace_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
    owner_id: row.owner_id ?? 'local_user',
  };
}

function rowToMessage(row: MessageRow): ConversationMessage {
  return {
    schema_version: SCHEMA_VERSION,
    id: row.id,
    conversation_id: row.conversation_id,
    role: row.role as 'user' | 'assistant',
    content: row.content,
    metadata: JSON.parse(row.metadata_json) as Record<string, unknown>,
    created_at: row.created_at,
  };
}

export class ConversationService {
  private readonly db: Database.Database;
  private readonly validator: ContractValidator;
  private readonly timezone: string;

  constructor(
    db: Database.Database,
    validator: ContractValidator,
    timezone?: string,
  ) {
    this.db = db;
    this.validator = validator;
    this.timezone = timezone || 'UTC';
  }

  create(input: {
    title: string;
    workspace_id?: string | null;
    ownerId?: string;
  }): Conversation & { owner_id: string } {
    const title = input.title?.trim();
    if (!title) {
      throw new ConversationError('validation_error', 400, 'Conversation title is required');
    }

    const workspaceId = input.workspace_id ?? null;
    if (workspaceId !== null) {
      const ws = this.db
        .prepare('SELECT id FROM workspaces WHERE id = ?')
        .get(workspaceId) as { id: string } | undefined;
      if (!ws) {
        throw new ConversationError(
          'workspace_not_found',
          404,
          `Workspace not found: ${workspaceId}`,
        );
      }
    }

    const ts = nowRuntimeTimestamp(this.timezone);
    const id = createId('conv');
    const conv: Conversation = {
      schema_version: SCHEMA_VERSION,
      id,
      title,
      workspace_id: workspaceId,
      created_at: ts.utc,
      updated_at: ts.utc,
    };

    const check = this.validator.validate('conversation.schema.json', conv);
    if (!check.valid) {
      throw new ConversationError('schema_violation', 400, 'Conversation failed schema validation', {
        errors: check.errors,
      });
    }

    const ownerId = input.ownerId ?? 'local_user';
    this.db
      .prepare(
        `INSERT INTO conversations (id, title, workspace_id, created_at, updated_at, owner_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        conv.id,
        conv.title,
        conv.workspace_id,
        conv.created_at,
        conv.updated_at,
        ownerId,
      );

    return { ...conv, owner_id: ownerId };
  }

  list(ownerId?: string): Array<Conversation & { owner_id: string }> {
    const rows = ownerId
      ? (this.db
          .prepare(
            'SELECT * FROM conversations WHERE owner_id = ? ORDER BY updated_at DESC, id DESC',
          )
          .all(ownerId) as ConversationRow[])
      : (this.db
          .prepare('SELECT * FROM conversations ORDER BY updated_at DESC, id DESC')
          .all() as ConversationRow[]);
    return rows.map(rowToConversation);
  }

  getWithMessages(id: string): {
    conversation: Conversation & { owner_id: string };
    messages: ConversationMessage[];
  } {
    const convRow = this.db
      .prepare('SELECT * FROM conversations WHERE id = ?')
      .get(id) as ConversationRow | undefined;

    if (!convRow) {
      throw new ConversationError('not_found', 404, `Conversation not found: ${id}`);
    }

    const msgRows = this.db
      .prepare(
        'SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq ASC, id ASC',
      )
      .all(id) as MessageRow[];

    return {
      conversation: rowToConversation(convRow),
      messages: msgRows.map(rowToMessage),
    };
  }

  appendMessage(
    conversationId: string,
    input: {
      role: 'user' | 'assistant';
      content: string;
      metadata?: Record<string, unknown>;
    },
  ): ConversationMessage {
    if (input.role !== 'user' && input.role !== 'assistant') {
      throw new ConversationError(
        'validation_error',
        400,
        'Message role must be "user" or "assistant"',
      );
    }
    if (!input.content || !input.content.trim()) {
      throw new ConversationError(
        'validation_error',
        400,
        'Message content must not be empty',
      );
    }

    const tx = this.db.transaction((): ConversationMessage => {
      const convRow = this.db
        .prepare('SELECT id FROM conversations WHERE id = ?')
        .get(conversationId) as { id: string } | undefined;

      if (!convRow) {
        throw new ConversationError(
          'not_found',
          404,
          `Conversation not found: ${conversationId}`,
        );
      }

      const maxSeqRow = this.db
        .prepare(
          'SELECT COALESCE(MAX(seq), 0) as max_seq FROM messages WHERE conversation_id = ?',
        )
        .get(conversationId) as { max_seq: number };

      const nextSeq = maxSeqRow.max_seq + 1;
      const ts = nowRuntimeTimestamp(this.timezone);
      const msg: ConversationMessage = {
        schema_version: SCHEMA_VERSION,
        id: createId('msg'),
        conversation_id: conversationId,
        role: input.role,
        content: input.content,
        metadata: input.metadata ?? {},
        created_at: ts.utc,
      };

      const check = this.validator.validate('conversation-message.schema.json', msg);
      if (!check.valid) {
        throw new ConversationError(
          'schema_violation',
          400,
          'Message failed schema validation',
          { errors: check.errors },
        );
      }

      this.db
        .prepare(
          `INSERT INTO messages (id, seq, conversation_id, role, content, metadata_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          msg.id,
          nextSeq,
          msg.conversation_id,
          msg.role,
          msg.content,
          JSON.stringify(msg.metadata),
          msg.created_at,
        );

      this.db
        .prepare('UPDATE conversations SET updated_at = ? WHERE id = ?')
        .run(ts.utc, conversationId);

      return msg;
    });

    return tx();
  }

  delete(id: string): void {
    const info = this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
    if (info.changes === 0) {
      throw new ConversationError('not_found', 404, `Conversation not found: ${id}`);
    }
  }
}
