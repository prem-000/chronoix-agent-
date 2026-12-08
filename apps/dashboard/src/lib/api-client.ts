import type {
  Conversation,
  ConversationMessage,
  EvaluationReport,
  GitHubResearchReport,
  OrchestrationRun,
  Plan,
  WorkspaceIndex,
  WorkspaceRecord,
} from '@/types/contracts';

export interface WorkspaceFile {
  relative_path: string;
  canonical_path: string;
  content: string;
  size_bytes: number;
  sha256: string;
  retrieved_at: string;
}

export interface WorkspaceFileEntry {
  name: string;
  relative_path: string;
  type: 'file' | 'directory';
  size_bytes?: number;
}

const PROXY_BASE = '/api/chronix';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${PROXY_BASE}${path}`, {
    ...init,
    headers: {
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers ?? {}),
    },
  });

  const data = (await res.json().catch(() => null)) as
    | { error?: { code?: string; message?: string } | string }
    | null;

  if (!res.ok) {
    const errObj = data?.error;
    const code =
      typeof errObj === 'object' && errObj?.code ? errObj.code : 'request_failed';
    const message =
      typeof errObj === 'object' && errObj?.message
        ? errObj.message
        : typeof errObj === 'string'
          ? errObj
          : `Request failed with HTTP ${res.status}`;
    throw new ApiClientError(res.status, code, message);
  }

  return data as T;
}

export const chronixApi = {
  listWorkspaces(): Promise<{ workspaces: WorkspaceRecord[] }> {
    return requestJson('/v1/workspaces');
  },

  authorizeWorkspace(
    folderPath: string,
    name?: string,
  ): Promise<{ workspace: WorkspaceRecord }> {
    return requestJson('/v1/workspaces', {
      method: 'POST',
      body: JSON.stringify({ path: folderPath, ...(name ? { name } : {}) }),
    });
  },

  getWorkspaceIndex(workspaceId: string): Promise<WorkspaceIndex> {
    return requestJson(`/v1/workspaces/${workspaceId}/index`);
  },

  reindexWorkspace(workspaceId: string): Promise<WorkspaceIndex> {
    return requestJson(`/v1/workspaces/${workspaceId}/reindex`, {
      method: 'POST',
    });
  },

  getWorkspaceFile(workspaceId: string, path: string): Promise<{ file: WorkspaceFile }> {
    return requestJson(`/v1/workspaces/${workspaceId}/file?path=${encodeURIComponent(path)}`);
  },

  listWorkspaceFiles(
    workspaceId: string,
    path = '',
  ): Promise<{ entries: WorkspaceFileEntry[] }> {
    return requestJson(`/v1/workspaces/${workspaceId}/files?path=${encodeURIComponent(path)}`);
  },

  revokeWorkspace(workspaceId: string): Promise<{ workspace: WorkspaceRecord }> {
    return requestJson(`/v1/workspaces/${workspaceId}`, {
      method: 'DELETE',
    });
  },

  listConversations(): Promise<{ conversations: Conversation[] }> {
    return requestJson('/api/conversations');
  },

  createConversation(
    title: string,
    workspaceId: string | null,
  ): Promise<{ conversation: Conversation }> {
    return requestJson('/api/conversations', {
      method: 'POST',
      body: JSON.stringify({ title, workspace_id: workspaceId }),
    });
  },

  getConversation(id: string): Promise<{
    conversation: Conversation;
    messages: ConversationMessage[];
  }> {
    return requestJson(`/api/conversations/${id}`);
  },

  listRuns(conversationId: string): Promise<{
    runs: OrchestrationRun[];
    plans: Plan[];
  }> {
    return requestJson(`/api/conversations/${conversationId}/runs`);
  },

  startRun(
    conversationId: string,
    message: string,
    workspaceId: string | null,
  ): Promise<{ run: OrchestrationRun }> {
    return requestJson(`/api/conversations/${conversationId}/runs`, {
      method: 'POST',
      body: JSON.stringify({ message, workspace_id: workspaceId }),
    });
  },

  cancelRun(
    conversationId: string,
    runId: string,
  ): Promise<{ run: OrchestrationRun }> {
    return requestJson(`/api/conversations/${conversationId}/runs/${runId}/cancel`, {
      method: 'POST',
    });
  },

  getProvidersHealth(): Promise<{
    providers: Array<{ provider_id: string; status: string; reason?: string }>;
  }> {
    return requestJson('/v1/providers/health');
  },

  getGitHubStatus(): Promise<{
    connected: boolean;
    token_hint: string | null;
    authorized_private_repos: string[];
    connected_at: string | null;
    rate_limit: {
      remaining: number | null;
      limit: number | null;
      resetAtEpochMs: number | null;
    };
  }> {
    return requestJson('/v1/github/status');
  },

  connectGitHub(
    token: string,
    authorizedPrivateRepos: string[] = [],
  ): Promise<{
    connected: boolean;
    token_hint: string | null;
    authorized_private_repos: string[];
  }> {
    return requestJson('/v1/github/connect', {
      method: 'POST',
      body: JSON.stringify({
        token,
        authorized_private_repos: authorizedPrivateRepos,
      }),
    });
  },

  disconnectGitHub(): Promise<{ connected: boolean }> {
    return requestJson('/v1/github/disconnect', {
      method: 'DELETE',
    });
  },

  rerankResearch(
    reportId: string,
    weights: Record<string, number>,
  ): Promise<{ report: GitHubResearchReport }> {
    return requestJson(`/v1/research/${reportId}/rerank`, {
      method: 'POST',
      body: JSON.stringify({ weights }),
    });
  },

  evaluateConversation(
    conversationId: string,
    workspaceId?: string | null,
  ): Promise<{ report: EvaluationReport }> {
    return requestJson('/v1/evaluations', {
      method: 'POST',
      body: JSON.stringify({
        conversation_id: conversationId,
        ...(workspaceId ? { workspace_id: workspaceId } : {}),
      }),
    });
  },

  listEvaluations(conversationId: string): Promise<{ evaluations: EvaluationReport[] }> {
    return requestJson(`/api/conversations/${conversationId}/evaluations`);
  },
};
