import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AppShell } from '../src/components/layout/AppShell';
import { ChatContainer } from '../src/components/chat/ChatContainer';
import { chronixApi } from '../src/lib/api-client';
import type { Conversation, ConversationMessage, Plan, WorkspaceRecord } from '../src/types/contracts';

vi.mock('../src/lib/event-stream', () => ({ subscribeRunEvents: vi.fn(async () => {}) }));

afterEach(() => {
  vi.restoreAllMocks();
});

const workspaceA: WorkspaceRecord = {
  id: 'ws_a', name: 'alpha', root_path: 'C:/alpha', canonical_root: 'C:/alpha',
  status: 'authorized', tree_hash: 'a'.repeat(64), authorized_at: '2026-12-03T16:30:00Z',
  revoked_at: null, metadata: {},
};
const workspaceB: WorkspaceRecord = { ...workspaceA, id: 'ws_b', name: 'beta', root_path: 'C:/beta', canonical_root: 'C:/beta' };
const conversations: Conversation[] = [
  { schema_version: '1.0.0', id: 'conv_a', title: 'Alpha review', workspace_id: 'ws_a', created_at: '2026-12-03T16:30:00Z', updated_at: '2026-12-03T16:30:00Z' },
  { schema_version: '1.0.0', id: 'conv_b', title: 'Beta review', workspace_id: 'ws_b', created_at: '2026-12-03T16:30:00Z', updated_at: '2026-12-03T16:30:00Z' },
];
const assistant: ConversationMessage = {
  schema_version: '1.0.0', id: 'msg_1', conversation_id: 'conv_a', role: 'assistant',
  content: '**Overview.**\n\n- One item\n- Two items\n\n```ts\nconst answer = 1;\n```\n\nSee `src/main.ts`.',
  metadata: { evidence_refs: [{ locator: 'src/main.ts:2-3', note: 'Implementation' }] },
  created_at: '2026-12-03T16:30:00Z',
};
const plan: Plan = {
  schema_version: '1.0.0', plan_id: 'plan_1', conversation_id: 'conv_a', task_id: 'task_1',
  goal: 'Review code', status: 'completed', created_at: '2026-12-03T16:30:00Z', updated_at: '2026-12-03T16:30:00Z',
  steps: [{ schema_version: '1.0.0', step_id: 'step_1', index: 0, title: 'Inspect source', agent: 'workspace', status: 'completed', started_at: '2026-12-03T16:30:00Z', completed_at: '2026-12-03T16:30:00.250Z' }],
};

describe('Chronix workspace layout', () => {
  it('renders real answer blocks, expands run details, and opens cited lines read-only', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1670 });
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
    const readSource = vi.spyOn(chronixApi, 'getWorkspaceFile').mockResolvedValue({
      file: { relative_path: 'src/main.ts', canonical_path: 'C:/alpha/src/main.ts', content: 'one\ntwo\nthree', size_bytes: 13, sha256: 'hash', retrieved_at: '2026-12-03T16:30:00Z' },
    });

    render(
      <ChatContainer
        workspace={workspaceA}
        messages={[assistant]}
        activePlan={plan}
        activeRun={null}
        streamingText=""
        agentRecords={[]}
        error={null}
        onSend={async () => {}}
        onStop={async () => {}}
      />,
    );

    const answer = screen.getByTestId('message-assistant');
    expect(within(answer).getByText('Overview.').tagName).toBe('STRONG');
    expect(within(answer).getAllByRole('listitem')).toHaveLength(2);
    expect(within(answer).getByText('const answer = 1;')).toBeInTheDocument();
    expect(within(answer).getByRole('button', { name: 'Open source src/main.ts' })).toBeInTheDocument();
    const step = screen.getByRole('button', { name: 'Show diagnostics for Inspect source' });
    expect(step).toHaveTextContent('completed');
    fireEvent.click(step);
    expect(screen.getByTestId('step-details-step_1')).toHaveTextContent('250 ms');
    fireEvent.click(within(screen.getByRole('complementary', { name: 'Execution plan and sources' })).getByRole('button', { name: /main\.ts/ }));
    await waitFor(() => expect(readSource).toHaveBeenCalledWith('ws_a', 'src/main.ts'));
    expect(await screen.findByRole('dialog', { name: 'Source' })).toHaveTextContent('src/main.ts:2-3');
    await waitFor(() => expect(document.getElementById('source-line-2')).toHaveAttribute('data-highlighted', 'true'));
    expect(document.getElementById('source-line-1')).toHaveAttribute('data-highlighted', 'false');
  });

  it('uses a drawer and collapsible insights at a narrow width', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
    render(
      <ChatContainer
        workspace={workspaceA} messages={[assistant]} activePlan={plan} activeRun={null}
        streamingText="" agentRecords={[]} error={null} onSend={async () => {}} onStop={async () => {}}
      />,
    );
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Execution plan and sources' })).not.toBeInTheDocument());
    expect(screen.getByText('Execution plan', { selector: 'summary' })).toBeInTheDocument();
    expect(screen.getByText('Sources', { selector: 'summary' })).toBeInTheDocument();
    expect(screen.getByLabelText('Message input')).toBeInTheDocument();
  });

  it('switches persisted conversations and creates a new one using the active workspace', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1670 });
    vi.spyOn(chronixApi, 'listWorkspaces').mockResolvedValue({ workspaces: [workspaceA, workspaceB] });
    vi.spyOn(chronixApi, 'getWorkspaceIndex').mockResolvedValue({ schema_version: '1.0.0', workspace_id: 'ws_a', status: 'indexed', indexed_at: { value: '2026-12-03T16:30:00Z', retrieved_at: '2026-12-03T16:30:00Z' }, stack: [], file_count: 1, dependencies: [], summary: 'Ready' });
    vi.spyOn(chronixApi, 'listConversations').mockResolvedValue({ conversations });
    vi.spyOn(chronixApi, 'getGitHubStatus').mockRejectedValue(new Error('offline'));
    vi.spyOn(chronixApi, 'getConversation').mockImplementation(async (id) => ({
      conversation: conversations.find((item) => item.id === id) ?? conversations[0]!,
      messages: id === 'conv_a' ? [assistant] : [],
    }));
    vi.spyOn(chronixApi, 'listRuns').mockImplementation(async (id) => ({ runs: [], plans: id === 'conv_a' ? [plan] : [] }));
    const created: Conversation = { ...conversations[0]!, id: 'conv_new', title: 'Analyze architecture' };
    const create = vi.spyOn(chronixApi, 'createConversation').mockResolvedValue({ conversation: created });
    const start = vi.spyOn(chronixApi, 'startRun').mockResolvedValue({ run: {
      schema_version: '1.0.0', run_id: 'run_1', conversation_id: 'conv_new', status: 'running',
      user_request: 'Analyze architecture', created_at: '2026-12-03T16:30:00Z', updated_at: '2026-12-03T16:30:00Z',
    } });

    render(<AppShell />);
    fireEvent.click(await screen.findByRole('button', { name: 'Conversations' }));
    fireEvent.click(await screen.findByRole('button', { name: /Beta review/ }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Beta review' })).toBeInTheDocument());
    expect(screen.getAllByText('beta').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Conversations' }));
    fireEvent.click(screen.getByRole('button', { name: /Alpha review/ }));
    await waitFor(() => expect(screen.getByTestId('execution-plan')).toBeInTheDocument());
    expect(within(screen.getByRole('complementary', { name: 'Execution plan and sources' })).getByRole('button', { name: /main\.ts/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
    expect(screen.queryByTestId('execution-plan')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Message input'), { target: { value: 'Analyze architecture' } });
    fireEvent.keyDown(screen.getByLabelText('Message input'), { key: 'Enter' });
    await waitFor(() => expect(create).toHaveBeenCalledWith('Analyze architecture', 'ws_a'));
    await waitFor(() => expect(start).toHaveBeenCalledWith('conv_new', 'Analyze architecture', 'ws_a'));
  });
});
