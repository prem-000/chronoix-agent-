import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ChatContainer } from '../src/components/chat/ChatContainer';
import { Sidebar } from '../src/components/layout/Sidebar';
import { WorkspacePage } from '../src/components/workspace/WorkspacePage';
import type {
  Conversation,
  ConversationMessage,
  OrchestrationRun,
  Plan,
  WorkspaceRecord,
} from '../src/types/contracts';

const MOCK_WORKSPACE: WorkspaceRecord = {
  id: 'ws_01JE6A1B2C3D4E5F6G7H8J9K0P',
  name: 'chronoix',
  root_path: 'C:/projects/chronoix',
  canonical_root: 'C:\\projects\\chronoix',
  status: 'authorized',
  tree_hash: 'a'.repeat(64),
  authorized_at: '2026-12-03T16:30:00.000Z',
  revoked_at: null,
  metadata: {},
};

const MOCK_PLAN: Plan = {
  schema_version: '1.0.0',
  plan_id: 'plan_01JE6A1B2C3D4E5F6G7H8J9K0M',
  conversation_id: 'conv_01JE6A1B2C3D4E5F6G7H8J9K0N',
  task_id: 'task_01JE6A1B2C3D4E5F6G7H8J9K0Q',
  goal: 'Analyze project architecture',
  status: 'active',
  steps: [
    {
      schema_version: '1.0.0',
      step_id: 'step_1',
      index: 0,
      title: 'Inspect workspace',
      description: 'Read workspace index',
      agent: 'workspace',
      status: 'completed',
      started_at: '2026-12-03T16:30:00.000Z',
      completed_at: '2026-12-03T16:30:00.250Z',
      evidence_refs: ['ev_1'],
    },
    {
      schema_version: '1.0.0',
      step_id: 'step_2',
      index: 1,
      title: 'Analyze dependencies',
      agent: 'workspace',
      status: 'in_progress',
    },
  ],
  created_at: '2026-12-03T16:30:00.000Z',
  updated_at: '2026-12-03T16:30:01.000Z',
};

describe('Phase 3 — D1 Shell, D2 Chat, Execution Plan & Workspace', () => {
  it('submits message on Enter, inserts newline on Shift+Enter, and renders Stop button while running', async () => {
    const onSend = vi.fn(async () => {});
    const onStop = vi.fn(async () => {});

    const { rerender } = render(
      <ChatContainer
        workspace={MOCK_WORKSPACE}
        messages={[]}
        activePlan={null}
        activeRun={null}
        streamingText=""
        agentRecords={[]}
        error={null}
        onSend={onSend}
        onStop={onStop}
      />,
    );

    const input = screen.getByLabelText('Message input');
    fireEvent.change(input, { target: { value: 'Analyze architecture' } });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Enter', shiftKey: false });
    expect(onSend).toHaveBeenCalledWith('Analyze architecture');

    const runningRun: OrchestrationRun = {
      schema_version: '1.0.0',
      run_id: 'run_1',
      conversation_id: 'conv_1',
      status: 'running',
      user_request: 'Analyze architecture',
      created_at: '2026-12-03T16:30:00.000Z',
      updated_at: '2026-12-03T16:30:00.000Z',
    };

    rerender(
      <ChatContainer
        workspace={MOCK_WORKSPACE}
        messages={[]}
        activePlan={MOCK_PLAN}
        activeRun={runningRun}
        streamingText="Partial response..."
        agentRecords={[]}
        error={null}
        onSend={onSend}
        onStop={onStop}
      />,
    );

    expect(screen.getByTestId('streaming-indicator')).toBeInTheDocument();
    expect(screen.getByTestId('streaming-message')).toHaveTextContent('Partial response...');

    fireEvent.click(screen.getByText('Stop'));
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it('renders dynamic ExecutionPlan and expands step to show agent observability', () => {
    const messages: ConversationMessage[] = [
      {
        schema_version: '1.0.0',
        id: 'msg_1',
        conversation_id: 'conv_01JE6A1B2C3D4E5F6G7H8J9K0N',
        role: 'user',
        content: 'Analyze project architecture',
        metadata: {},
        created_at: '2026-12-03T16:30:00.000Z',
      },
    ];

    render(
      <ChatContainer
        workspace={MOCK_WORKSPACE}
        messages={messages}
        activePlan={MOCK_PLAN}
        activeRun={null}
        streamingText=""
        agentRecords={[
          {
            agent_id: 'mastra_workspace_agent',
            run_id: 'run_1',
            task_id: 'task_1',
            status: 'completed',
            tool_calls: [
              {
                tool_name: 'getWorkspaceIndex',
                output_summary: 'object(status)',
                duration_ms: 14,
              },
            ],
            findings: ['Workspace indexed (10 files).'],
            evidence_refs: ['ev_1'],
          },
        ]}
        error={null}
        onSend={async () => {}}
        onStop={async () => {}}
      />,
    );

    expect(screen.getByTestId('execution-plan')).toBeInTheDocument();
    const stepBtn = screen.getByText(/1\. Inspect workspace/);
    fireEvent.click(stepBtn);

    const details = screen.getByTestId('step-details-step_1');
    expect(details).toHaveTextContent('mastra_workspace_agent');
    expect(details).toHaveTextContent('getWorkspaceIndex');
    expect(details).toHaveTextContent('ev_1');
  });

  it('renders the section rail and opens the conversations drawer', () => {
    const onSelectConv = vi.fn();
    const onCloseMobile = vi.fn();
    const convs: Conversation[] = [
      {
        schema_version: '1.0.0',
        id: 'conv_1',
        title: 'Dependency Audit',
        workspace_id: 'ws_1',
        created_at: '2026-12-03T16:30:00.000Z',
        updated_at: '2026-12-03T16:30:00.000Z',
      },
    ];

    render(
      <Sidebar
        activeNav="conversations"
        panelOpen={true}
        onSelectNav={() => {}}
        onClosePanel={onCloseMobile}
        conversations={convs}
        activeConversationId={null}
        onSelectConversation={onSelectConv}
        onNewConversation={() => {}}
      />,
    );

    expect(screen.getByRole('button', { name: 'Agents' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sources' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Code' })).toBeInTheDocument();
    expect(screen.queryByText('Research')).not.toBeInTheDocument();
    expect(screen.queryByText('Memory')).not.toBeInTheDocument();
    expect(screen.queryByText('Evaluations')).not.toBeInTheDocument();

    expect(screen.getByRole('complementary', { name: 'conversations sidebar' })).toBeInTheDocument();
    fireEvent.click(screen.getByText('Dependency Audit'));
    expect(onSelectConv).toHaveBeenCalledWith('conv_1');
    expect(onCloseMobile).toHaveBeenCalledTimes(1);
  });

  it('renders WorkspacePage empty state, authorization, and error state', () => {
    const onAuthorize = vi.fn(async () => {});
    render(
      <WorkspacePage
        workspace={null}
        index={null}
        error="Path outside allowed root"
        busy={false}
        onAuthorize={onAuthorize}
        onReindex={async () => {}}
        onRevoke={async () => {}}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Path outside allowed root');
    expect(screen.getByText('No Workspace Connected')).toBeInTheDocument();
    const pathInput = screen.getByPlaceholderText('C:\\Users\\ADMIN\\projects\\my-app');
    fireEvent.change(pathInput, { target: { value: 'C:\\projects\\demo' } });
    fireEvent.click(screen.getByText('Authorize Read-Only'));
    expect(onAuthorize).toHaveBeenCalledWith('C:\\projects\\demo', undefined);
  });
});
