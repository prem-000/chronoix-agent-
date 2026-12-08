'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui';
import { ChatContainer } from '@/components/chat/ChatContainer';
import { Sidebar, type ChatPanelFocus, type NavDestination } from '@/components/layout/Sidebar';
import { Topbar } from '@/components/layout/Topbar';
import type { AgentObservabilityRecord } from '@/components/planning/ExecutionPlan';
import { GitHubSettings } from '@/components/settings/GitHubSettings';
import { WorkspacePage } from '@/components/workspace/WorkspacePage';
import { chronixApi } from '@/lib/api-client';
import { subscribeRunEvents } from '@/lib/event-stream';
import type {
  Conversation,
  ConversationMessage,
  OrchestrationRun,
  Plan,
  StreamEvent,
  WorkspaceIndex,
  WorkspaceRecord,
} from '@/types/contracts';

function SectionView({ title, description, items }: { title: string; description: string; items: string[] }) {
  return (
    <section
      aria-label={title}
      style={{
        minWidth: 0,
        flex: 1,
        overflowY: 'auto',
        padding: 'var(--space-6) var(--space-4)',
      }}
    >
      <div style={{ width: 'min(100%, 840px)', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 'var(--text-page-title)', letterSpacing: '-0.025em' }}>{title}</h2>
          <p style={{ margin: 'var(--space-2) 0 0', color: 'var(--text-secondary)' }}>{description}</p>
        </div>
        <Card>
          <CardContent>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
              {items.map((item) => (
                <div key={item} style={{ padding: 'var(--space-3)', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-primary)' }}>
                  {item}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>
    </section>
  );
}

export function AppShell() {
  const [activeNav, setActiveNav] = useState<NavDestination>('conversations');
  const [sectionPanelOpen, setSectionPanelOpen] = useState(false);
  const [chatPanelFocus, setChatPanelFocus] = useState<ChatPanelFocus>('plan');
  const [chatPanelRequest, setChatPanelRequest] = useState(0);
  const [chatDraft, setChatDraft] = useState('');
  const [composerFocusRequest, setComposerFocusRequest] = useState(0);
  const [searchSelection, setSearchSelection] = useState('Choose a result from the search sidebar.');

  const [workspace, setWorkspace] = useState<WorkspaceRecord | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceRecord[]>([]);
  const [workspaceIndex, setWorkspaceIndex] = useState<WorkspaceIndex | null>(null);
  const [wsError, setWsError] = useState<string | null>(null);
  const [wsBusy, setWsBusy] = useState(false);

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [activePlan, setActivePlan] = useState<Plan | null>(null);
  const [activeRun, setActiveRun] = useState<OrchestrationRun | null>(null);
  const [streamingText, setStreamingText] = useState('');
  const [agentRecords, setAgentRecords] = useState<AgentObservabilityRecord[]>([]);
  const [chatError, setChatError] = useState<string | null>(null);
  const [ghConnected, setGhConnected] = useState(false);
  const [ghHint, setGhHint] = useState<string | null>(null);
  const [ghPrivateRepos, setGhPrivateRepos] = useState<string[]>([]);
  const [ghRateRem, setGhRateRem] = useState<number | null>(null);
  const [ghRateMax, setGhRateMax] = useState<number | null>(null);
  const [ghError, setGhError] = useState<string | null>(null);
  const [ghBusy, setGhBusy] = useState(false);

  const streamAbortRef = useRef<AbortController | null>(null);
  const lastEventIdRef = useRef<string | undefined>(undefined);
  const activeConvRef = useRef<string | null>(null);
  const conversationRequestRef = useRef(0);
  const streamingTextRef = useRef('');

  const updateStreamingText = useCallback((next: string | ((prev: string) => string)) => {
    setStreamingText((prev) => {
      const resolved = typeof next === 'function' ? next(prev) : next;
      streamingTextRef.current = resolved;
      return resolved;
    });
  }, []);

  const preservePartialAssistantMessage = useCallback(
    (convId: string, reasonSuffix: string) => {
      const partial = streamingTextRef.current.trim();
      if (!partial) return;
      updateStreamingText('');
      setMessages((prev) => [
        ...prev,
        {
          schema_version: '1.0.0',
          id: `msg_partial_${Date.now()}`,
          conversation_id: convId,
          role: 'assistant',
          content: `${partial}\n\n_(${reasonSuffix})_`,
          metadata: { partial: true },
          created_at: new Date().toISOString(),
        },
      ]);
    },
    [updateStreamingText],
  );

  const refreshInitial = useCallback(async () => {
    try {
      const [wsRes, convRes] = await Promise.all([
        chronixApi.listWorkspaces(),
        chronixApi.listConversations(),
      ]);
      const firstWs = wsRes.workspaces[0] ?? null;
      setWorkspaces(wsRes.workspaces);
      if (activeConvRef.current === null) setWorkspace(firstWs);
      if (firstWs) {
        let idx = await chronixApi.getWorkspaceIndex(firstWs.id).catch(() => null);
        if (idx && idx.status === 'not_indexed') {
          idx = await chronixApi.reindexWorkspace(firstWs.id).catch(() => idx);
        }
        if (activeConvRef.current === null) setWorkspaceIndex(idx);
      }
      setConversations(convRes.conversations);
      const gh = await chronixApi.getGitHubStatus().catch(() => null);
      if (gh) {
        setGhConnected(gh.connected);
        setGhHint(gh.token_hint);
        setGhPrivateRepos(gh.authorized_private_repos);
        setGhRateRem(gh.rate_limit.remaining);
        setGhRateMax(gh.rate_limit.limit);
      }
    } catch {
      // Backend might not be running during static render
    }
  }, []);

  useEffect(() => {
    void refreshInitial();
    return () => {
      streamAbortRef.current?.abort();
    };
  }, [refreshInitial]);

  const attachRunStream = useCallback(
    (convId: string, runId: string) => {
      streamAbortRef.current?.abort();
      const controller = new AbortController();
      streamAbortRef.current = controller;

      void subscribeRunEvents({
        conversationId: convId,
        runId,
        ...(lastEventIdRef.current ? { lastEventId: lastEventIdRef.current } : {}),
        signal: controller.signal,
        onEvent: (ev: StreamEvent) => {
          if (controller.signal.aborted || activeConvRef.current !== convId) return;
          setChatError(null);
          lastEventIdRef.current = ev.event_id;
          const payload = ev.payload;

          if (ev.event_type === 'plan.created' || ev.event_type === 'plan.updated') {
            if (payload.plan) {
              setActivePlan(payload.plan as Plan);
            }
          } else if (ev.event_type === 'step.started') {
            const stepId = String(payload.step_id ?? '');
            setActivePlan((prev) =>
              prev
                ? {
                    ...prev,
                    steps: prev.steps.map((s) =>
                      s.step_id === stepId ? { ...s, status: 'in_progress' } : s,
                    ),
                  }
                : prev,
            );
          } else if (ev.event_type === 'step.completed') {
            const stepId = String(payload.step_id ?? '');
            setActivePlan((prev) =>
              prev
                ? {
                    ...prev,
                    steps: prev.steps.map((s) =>
                      s.step_id === stepId ? { ...s, status: 'completed' } : s,
                    ),
                  }
                : prev,
            );
          } else if (ev.event_type === 'step.failed') {
            const stepId = String(payload.step_id ?? '');
            const errMsg = typeof payload.error === 'string' ? payload.error : undefined;
            setActivePlan((prev) =>
              prev
                ? {
                    ...prev,
                    steps: prev.steps.map((s) =>
                      s.step_id === stepId
                        ? { ...s, status: 'failed', ...(errMsg ? { error: errMsg } : {}) }
                        : s,
                    ),
                  }
                : prev,
            );
          } else if (ev.event_type === 'agent.completed' && payload.record) {
            setAgentRecords((prev) => [
              ...prev,
              payload.record as AgentObservabilityRecord,
            ]);
          } else if (ev.event_type === 'message.delta') {
            const delta = typeof payload.delta === 'string' ? payload.delta : '';
            updateStreamingText((prev) => prev + delta);
          } else if (
            ev.event_type === 'run.completed' ||
            ev.event_type === 'run.failed' ||
            ev.event_type === 'run.cancelled'
          ) {
            const finalStatus =
              ev.event_type === 'run.completed'
                ? 'completed'
                : ev.event_type === 'run.cancelled'
                  ? 'cancelled'
                  : 'failed';
            setActiveRun((prev) =>
              prev ? { ...prev, status: finalStatus } : prev,
            );
            void chronixApi.getConversation(convId).then((res) => {
              if (activeConvRef.current === convId) {
                setMessages(res.messages);
                updateStreamingText('');
              }
            }).catch(() => {
              if (activeConvRef.current === convId) {
                preservePartialAssistantMessage(convId, `Run ${finalStatus}`);
              }
            });
            void chronixApi.listConversations().then((res) => {
              setConversations(res.conversations);
            });
          }
        },
        onError: (err) => {
          if (!controller.signal.aborted && activeConvRef.current === convId) {
            preservePartialAssistantMessage(convId, 'Partial response — stream interrupted');
            setChatError(err.message);
          }
        },
      });
    },
    [preservePartialAssistantMessage, updateStreamingText],
  );

  const openConversation = async (id: string) => {
    const requestId = ++conversationRequestRef.current;
    streamAbortRef.current?.abort();
    activeConvRef.current = id;
    setActiveConvId(id);
    setMessages([]);
    setActivePlan(null);
    setActiveRun(null);
    setAgentRecords([]);
    setChatError(null);
    updateStreamingText('');
    lastEventIdRef.current = undefined;
    try {
      const [convData, runsData] = await Promise.all([
        chronixApi.getConversation(id),
        chronixApi.listRuns(id),
      ]);
      if (requestId !== conversationRequestRef.current) return;
      const conversationWorkspace = workspaces.find(
        (item) => item.id === convData.conversation.workspace_id,
      ) ?? null;
      setWorkspace(conversationWorkspace);
      setWorkspaceIndex(null);
      if (conversationWorkspace) {
        void chronixApi.getWorkspaceIndex(conversationWorkspace.id)
          .then((index) => {
            if (requestId === conversationRequestRef.current) setWorkspaceIndex(index);
          })
          .catch(() => undefined);
      }
      setMessages(convData.messages);
      const latestRun = runsData.runs[runsData.runs.length - 1] ?? null;
      const latestPlan = runsData.plans.find((plan) => plan.plan_id === latestRun?.plan_id)
        ?? runsData.plans[runsData.plans.length - 1]
        ?? null;
      setActivePlan(latestPlan);
      setActiveRun(latestRun);

      const records = Array.isArray(latestRun?.state?.agent_records)
        ? (latestRun.state.agent_records as AgentObservabilityRecord[])
        : [];
      setAgentRecords(records);

      if (latestRun && (latestRun.status === 'running' || latestRun.status === 'queued')) {
        attachRunStream(id, latestRun.run_id);
      }
    } catch (err) {
      if (requestId === conversationRequestRef.current) {
        setChatError(err instanceof Error ? err.message : 'Failed to load conversation');
      }
    }
  };

  const startNewConversation = (focusComposer = false) => {
    ++conversationRequestRef.current;
    streamAbortRef.current?.abort();
    activeConvRef.current = null;
    lastEventIdRef.current = undefined;
    setActiveConvId(null);
    setMessages([]);
    setActivePlan(null);
    setActiveRun(null);
    updateStreamingText('');
    setAgentRecords([]);
    setChatError(null);
    setChatDraft('');
    if (focusComposer) setComposerFocusRequest((request) => request + 1);
  };

  const handleSend = async (text: string) => {
    setChatError(null);
    updateStreamingText('');
    setActivePlan(null);
    setAgentRecords([]);
    lastEventIdRef.current = undefined;

    try {
      let convId = activeConvId;
      if (!convId) {
        const created = await chronixApi.createConversation(
          text.slice(0, 60),
          workspace?.id ?? null,
        );
        convId = created.conversation.id;
        activeConvRef.current = convId;
        setActiveConvId(convId);
        setConversations((prev) => [created.conversation, ...prev]);
      }

      const { run } = await chronixApi.startRun(
        convId,
        text,
        activeWorkspace?.id ?? null,
      );
      if (activeConvRef.current === convId) setActiveRun(run);
      const convRes = await chronixApi.getConversation(convId);
      if (activeConvRef.current === convId) setMessages(convRes.messages);

      if (activeConvRef.current === convId) attachRunStream(convId, run.run_id);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Failed to submit message');
    }
  };

  const handleStop = async () => {
    if (!activeConvId || !activeRun) return;
    streamAbortRef.current?.abort();
    preservePartialAssistantMessage(activeConvId, 'Stopped by user');
    try {
      const { run } = await chronixApi.cancelRun(activeConvId, activeRun.run_id);
      setActiveRun(run);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Failed to cancel run');
    }
  };

  const activeTitle =
    activeNav === 'home' ? 'Workspace dashboard'
      : activeNav === 'code' ? 'Code'
        : activeNav === 'sources' ? 'Sources'
          : activeNav === 'agents' ? 'Agents'
            : activeNav === 'search' ? 'Search'
              : activeNav === 'settings' ? 'Settings'
                : conversations.find((c) => c.id === activeConvId)?.title ?? 'New Conversation';

  const activeConversation = conversations.find((conversation) => conversation.id === activeConvId);
  const activeWorkspace = activeConvId
    ? workspaces.find((item) => item.id === activeConversation?.workspace_id) ?? null
    : workspace;

  const selectSection = (section: NavDestination) => {
    if (section === activeNav) {
      setSectionPanelOpen((open) => !open);
    } else {
      setActiveNav(section);
      setSectionPanelOpen(true);
    }
  };

  const openNewConversation = () => {
    startNewConversation(true);
    setActiveNav('conversations');
    setSectionPanelOpen(true);
  };

  return (
    <div className="chronix-app-shell">
      <Sidebar
        activeNav={activeNav}
        panelOpen={sectionPanelOpen}
        onSelectNav={selectSection}
        onClosePanel={() => setSectionPanelOpen(false)}
        conversations={conversations}
        activeConversationId={activeConvId}
        onSelectConversation={(id) => {
          setActiveNav('conversations');
          void openConversation(id);
        }}
        onNewConversation={openNewConversation}
        onOpenChatPanel={(panel) => {
          setChatPanelFocus(panel);
          setChatPanelRequest((value) => value + 1);
          setActiveNav('conversations');
        }}
        workspaceName={activeWorkspace?.name}
        workspacePath={activeWorkspace?.canonical_root}
        onSelectSearchResult={setSearchSelection}
      />

      <div className="chronix-main-shell">
        <Topbar
          title={activeTitle}
          workspace={activeWorkspace}
          onOpenMobileMenu={() => setSectionPanelOpen(true)}
        />

        <main className="chronix-main-content">
          {activeNav === 'conversations' && (
            <ChatContainer
              workspace={activeWorkspace}
              messages={messages}
              activePlan={activePlan}
              activeRun={activeRun}
              streamingText={streamingText}
              agentRecords={agentRecords}
              error={chatError}
              onSend={handleSend}
              onStop={handleStop}
              focusPanel={chatPanelFocus}
              focusPanelRequest={chatPanelRequest}
              draft={chatDraft}
              onDraftChange={setChatDraft}
              composerFocusRequest={composerFocusRequest}
              onRerankResearch={async (reportId, weights) => {
                const res = await chronixApi.rerankResearch(reportId, weights);
                return res.report;
              }}
            />
          )}

          {(activeNav === 'home' || activeNav === 'code') && (
            <div style={{ minWidth: 0, flex: 1, overflowY: 'auto' }}>
              <WorkspacePage
                workspace={workspace}
                index={workspaceIndex}
                error={wsError}
                busy={wsBusy}
                view={activeNav === 'code' ? 'code' : 'overview'}
                onAuthorize={async (folderPath, name) => {
                  setWsBusy(true);
                  setWsError(null);
                  try {
                    const res = await chronixApi.authorizeWorkspace(folderPath, name);
                    setWorkspace(res.workspace);
                    setWorkspaces((previous) => [res.workspace, ...previous]);
                    let idx = await chronixApi.getWorkspaceIndex(res.workspace.id);
                    if (idx.status === 'not_indexed') {
                      idx = await chronixApi.reindexWorkspace(res.workspace.id);
                    }
                    setWorkspaceIndex(idx);
                  } catch (err) {
                    setWsError(err instanceof Error ? err.message : 'Authorization failed');
                  } finally {
                    setWsBusy(false);
                  }
                }}
                onReindex={async () => {
                  if (!workspace) return;
                  setWsBusy(true);
                  setWsError(null);
                  try {
                    const idx = await chronixApi.reindexWorkspace(workspace.id);
                    setWorkspaceIndex(idx);
                  } catch (err) {
                    setWsError(err instanceof Error ? err.message : 'Reindex failed');
                  } finally {
                    setWsBusy(false);
                  }
                }}
                onRevoke={async () => {
                  if (!workspace) return;
                  setWsBusy(true);
                  setWsError(null);
                  try {
                    await chronixApi.revokeWorkspace(workspace.id);
                    setWorkspace((current) => current?.id === workspace.id
                      ? workspaces.find((item) => item.id !== workspace.id) ?? null
                      : current);
                    setWorkspaces((previous) => previous.filter((item) => item.id !== workspace.id));
                    setWorkspaceIndex(null);
                  } catch (err) {
                    setWsError(err instanceof Error ? err.message : 'Revoke failed');
                  } finally {
                    setWsBusy(false);
                  }
                }}
              />
            </div>
          )}

          {activeNav === 'sources' && (
            <SectionView
              title="Sources"
              description="Browse cited files, connected repositories, and research links for this workspace."
              items={['Cited files appear here as your research conversation develops.', 'Connected local workspace', 'Repository links and evidence']}
            />
          )}

          {activeNav === 'agents' && (
            <SectionView
              title="Agents and runs"
              description="Execution progress remains available with the conversation it belongs to."
              items={[
                activeRun ? `Current run: ${activeRun.status}` : 'No active run',
                activePlan ? `Plan: ${activePlan.goal}` : 'No execution plan for this conversation',
                `${agentRecords.length} recorded agent ${agentRecords.length === 1 ? 'event' : 'events'}`,
              ]}
            />
          )}

          {activeNav === 'search' && (
            <SectionView title="Search" description="Selected result" items={[searchSelection]} />
          )}

          {activeNav === 'settings' && (
            <div
              style={{
                flex: 1,
                overflowY: 'auto',
                maxWidth: '840px',
                margin: '0 auto',
                padding: 'var(--space-6) var(--space-4)',
                display: 'flex',
                flexDirection: 'column',
                gap: 'var(--space-4)',
              }}
            >
              <Card>
                <CardHeader>
                  <CardTitle>Runtime Settings</CardTitle>
                  <CardDescription>
                    Chronix runs locally with read-only workspace access and explicit session authentication.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                    <Badge variant="success">Read-only by construction</Badge>
                    <Badge variant="info">HttpOnly SSE Proxy</Badge>
                  </div>
                </CardContent>
              </Card>

              <GitHubSettings
                connected={ghConnected}
                tokenHint={ghHint}
                authorizedPrivateRepos={ghPrivateRepos}
                rateLimitRemaining={ghRateRem}
                rateLimitMax={ghRateMax}
                busy={ghBusy}
                error={ghError}
                onConnect={async (token, repos) => {
                  setGhBusy(true);
                  setGhError(null);
                  try {
                    const res = await chronixApi.connectGitHub(token, repos);
                    setGhConnected(res.connected);
                    setGhHint(res.token_hint);
                    setGhPrivateRepos(res.authorized_private_repos);
                  } catch (err) {
                    setGhError(err instanceof Error ? err.message : 'Failed to connect GitHub');
                  } finally {
                    setGhBusy(false);
                  }
                }}
                onDisconnect={async () => {
                  setGhBusy(true);
                  setGhError(null);
                  try {
                    await chronixApi.disconnectGitHub();
                    setGhConnected(false);
                    setGhHint(null);
                    setGhPrivateRepos([]);
                  } catch (err) {
                    setGhError(err instanceof Error ? err.message : 'Failed to disconnect GitHub');
                  } finally {
                    setGhBusy(false);
                  }
                }}
              />
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
