import type {
  Conversation,
  ConversationMessage,
  EvaluationReport,
  GitHubResearchReport,
  OrchestrationRun,
  StreamEvent,
} from '../../types/contracts.js';

export interface HostedUserRecord {
  user_id: string;
  email: string;
  password_hash: string;
  role: string;
  permissions: string[];
  created_at: string;
}

export interface UserRepository {
  create(user: HostedUserRecord): Promise<HostedUserRecord>;
  findByEmail(email: string): Promise<HostedUserRecord | null>;
  findById(userId: string): Promise<HostedUserRecord | null>;
}

export interface ConversationRepository {
  create(conv: Conversation & { owner_id: string }): Promise<Conversation & { owner_id: string }>;
  listByOwner(ownerId: string): Promise<Array<Conversation & { owner_id: string }>>;
  getById(id: string, ownerId: string): Promise<(Conversation & { owner_id: string }) | null>;
  appendMessage(
    conversationId: string,
    ownerId: string,
    msg: ConversationMessage,
  ): Promise<ConversationMessage>;
  listMessages(conversationId: string, ownerId: string): Promise<ConversationMessage[]>;
}

export interface RunRepository {
  create(run: OrchestrationRun & { owner_id: string }): Promise<OrchestrationRun>;
  getById(runId: string, ownerId: string): Promise<OrchestrationRun | null>;
  updateStatus(
    runId: string,
    ownerId: string,
    status: OrchestrationRun['status'],
    error?: string | null,
  ): Promise<void>;
}

export interface EventRepository {
  append(event: StreamEvent & { owner_id: string }): Promise<StreamEvent>;
  listAfter(runId: string, ownerId: string, afterEventId?: string): Promise<StreamEvent[]>;
}

export interface ResearchRepository {
  save(report: GitHubResearchReport & { owner_id: string }): Promise<void>;
  getById(reportId: string, ownerId: string): Promise<GitHubResearchReport | null>;
}

export interface EvaluationRepository {
  save(report: EvaluationReport & { owner_id: string }): Promise<void>;
  getById(evaluationId: string, ownerId: string): Promise<EvaluationReport | null>;
}
