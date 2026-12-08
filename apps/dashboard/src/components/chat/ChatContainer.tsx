'use client';

import React, { useEffect, useState } from 'react';
import { Badge } from '@/components/ui';
import { DiagramViewer } from '@/components/diagrams/DiagramViewer';
import { EvaluationReportView } from '@/components/evaluation/EvaluationReportView';
import { ResearchReportView } from '@/components/research/ResearchReportView';
import { WorkspaceInsights } from './WorkspaceInsights';
import { collectCitations } from '@/components/sources/SourcesPanel';
import { SourceViewer, type SourceCitation } from '@/components/sources/SourceViewer';
import type { AgentObservabilityRecord } from '@/components/planning/ExecutionPlan';
import type { ChatPanelFocus } from '@/components/layout/Sidebar';
import type {
  ConversationMessage,
  Diagram,
  EvaluationReport,
  GitHubResearchReport,
  OrchestrationRun,
  Plan,
  WorkspaceRecord,
} from '@/types/contracts';
import { MessageComposer } from './MessageComposer';

export interface ChatContainerProps {
  workspace: WorkspaceRecord | null;
  messages: ConversationMessage[];
  activePlan: Plan | null;
  activeRun: OrchestrationRun | null;
  streamingText: string;
  agentRecords: AgentObservabilityRecord[];
  error: string | null;
  onSend: (message: string) => Promise<void>;
  onStop: () => Promise<void>;
  onRerankResearch?: (
    reportId: string,
    weights: Record<string, number>,
  ) => Promise<GitHubResearchReport>;
  focusPanel?: ChatPanelFocus;
  focusPanelRequest?: number;
  draft?: string;
  onDraftChange?: (draft: string) => void;
  composerFocusRequest?: number;
}

function ChronixMark() {
  return (
    <span
      aria-label="Chronix"
      style={{
        display: 'grid',
        flex: '0 0 auto',
        width: 28,
        height: 28,
        placeItems: 'center',
        marginTop: 3,
        borderRadius: 8,
        background: 'var(--color-brand)',
        color: '#fff',
        boxShadow: '0 3px 9px rgba(91, 70, 216, 0.18)',
        fontSize: 14,
        fontWeight: 750,
        letterSpacing: '-0.09em',
      }}
    >
      C
    </span>
  );
}

function InlineText({
  text,
  citations = [],
  onOpenSource,
}: {
  text: string;
  citations?: SourceCitation[];
  onOpenSource?: (citation: SourceCitation) => void;
}) {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return (
    <>
      {parts.map((part, index) => {
        if (part.startsWith('**') && part.endsWith('**')) {
          return <strong key={index}>{part.slice(2, -2)}</strong>;
        }
        if (part.startsWith('`') && part.endsWith('`')) {
          const value = part.slice(1, -1);
          const citation = citations.find((item) => value === item.path || value.startsWith(`${item.path}:`));
          const style: React.CSSProperties = {
            padding: '1px 4px',
            borderRadius: 4,
            background: 'var(--color-brand-soft)',
            color: 'var(--color-brand-ink)',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
            fontSize: '0.9em',
            overflowWrap: 'anywhere',
          };
          if (citation && onOpenSource) {
            return (
              <button
                key={index}
                type="button"
                className="chronix-focusable"
                aria-label={`Open source ${value}`}
                onClick={() => onOpenSource(citation)}
                style={{ ...style, border: 0, cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 2 }}
              >
                {value}
              </button>
            );
          }
          return <code key={index} style={style}>{value}</code>;
        }
        return <React.Fragment key={index}>{part}</React.Fragment>;
      })}
    </>
  );
}

function AssistantText({
  content,
  citations = [],
  onOpenSource,
}: {
  content: string;
  citations?: SourceCitation[];
  onOpenSource?: (citation: SourceCitation) => void;
}) {
  const lines = content.split(/\r?\n/);
  const blocks: React.ReactNode[] = [];
  let cursor = 0;

  while (cursor < lines.length) {
    const line = lines[cursor] ?? '';
    if (!line.trim()) {
      cursor += 1;
      continue;
    }

    if (line.startsWith('```')) {
      const codeLines: string[] = [];
      const language = line.slice(3).trim();
      cursor += 1;
      while (cursor < lines.length && !(lines[cursor] ?? '').startsWith('```')) {
        codeLines.push(lines[cursor] ?? '');
        cursor += 1;
      }
      if (cursor < lines.length) cursor += 1;
      blocks.push(
        <pre
          key={`code-${cursor}`}
          style={{
            overflowX: 'auto',
            margin: '2px 0',
            padding: '12px 14px',
            borderRadius: 8,
            background: '#292732',
            color: '#f6f3fb',
            fontSize: 12,
            lineHeight: 1.55,
          }}
        >
          {language && <code style={{ display: 'block', marginBottom: 6, color: '#c2b8ff' }}>{language}</code>}
          <code>{codeLines.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      cursor += 1;
      blocks.push(
        <h3 key={`heading-${cursor}`} style={{ margin: '4px 0 0', fontSize: heading[1]?.length === 1 ? 17 : 15, lineHeight: 1.35 }}>
          <InlineText text={heading[2] ?? ''} citations={citations} onOpenSource={onOpenSource} />
        </h3>,
      );
      continue;
    }

    const unordered = /^\s*[-*]\s+(.+)$/.exec(line);
    const ordered = /^\s*\d+[.)]\s+(.+)$/.exec(line);
    if (unordered || ordered) {
      const listItems: Array<{ text: string; ordered: boolean }> = [];
      const isOrdered = Boolean(ordered);
      while (cursor < lines.length) {
        const current = lines[cursor] ?? '';
        const match = isOrdered
          ? /^\s*\d+[.)]\s+(.+)$/.exec(current)
          : /^\s*[-*]\s+(.+)$/.exec(current);
        if (!match) break;
        listItems.push({ text: match[1] ?? '', ordered: isOrdered });
        cursor += 1;
      }
      const List = isOrdered ? 'ol' : 'ul';
      blocks.push(
        <List key={`list-${cursor}`} style={{ margin: '3px 0 3px 20px', padding: 0 }}>
          {listItems.map((item, index) => (
            <li key={index}><InlineText text={item.text} citations={citations} onOpenSource={onOpenSource} /></li>
          ))}
        </List>,
      );
      continue;
    }

    const paragraph: string[] = [line];
    cursor += 1;
    while (cursor < lines.length) {
      const current = lines[cursor] ?? '';
      if (!current.trim() || current.startsWith('```') || /^#{1,6}\s+/.test(current) || /^\s*[-*]\s+/.test(current) || /^\s*\d+[.)]\s+/.test(current)) break;
      paragraph.push(current);
      cursor += 1;
    }
    blocks.push(
      <p key={`paragraph-${cursor}`} style={{ margin: 0 }}>
        <InlineText text={paragraph.join(' ')} citations={citations} onOpenSource={onOpenSource} />
      </p>,
    );
  }

  return <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 14, lineHeight: 1.62 }}>{blocks}</div>;
}

function useNarrowLayout(): boolean {
  const [isNarrow, setIsNarrow] = useState(false);
  useEffect(() => {
    const update = () => setIsNarrow(window.innerWidth <= 767);
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  return isNarrow;
}

export function ChatContainer({
  workspace,
  messages,
  activePlan,
  activeRun,
  streamingText,
  agentRecords,
  error,
  onSend,
  onStop,
  onRerankResearch,
  focusPanel = 'plan',
  focusPanelRequest = 0,
  draft,
  onDraftChange,
  composerFocusRequest = 0,
}: ChatContainerProps) {
  const isRunning = activeRun?.status === 'running' || activeRun?.status === 'queued';
  const narrow = useNarrowLayout();
  const [inlineSource, setInlineSource] = useState<SourceCitation | null>(null);
  const insights = (
    <WorkspaceInsights
      workspace={workspace}
      messages={messages}
      plan={activePlan}
      agentRecords={agentRecords}
      mobile={narrow}
      focus={focusPanel}
      focusRequest={focusPanelRequest}
    />
  );

  return (
    <div className="chronix-chat-layout">
      <section className="chronix-conversation-column" aria-label="Conversation">
        <div className="chronix-conversation-scroll">
          <div className="chronix-message-feed" style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
            {messages.length === 0 && !activePlan && !streamingText && (
              <div
                style={{
                  alignSelf: 'flex-start',
                  maxWidth: 560,
                  padding: '18px 20px',
                  borderRadius: 12,
                  border: '1px solid var(--border-subtle)',
                  background: 'var(--bg-header)',
                  color: 'var(--text-muted)',
                  fontSize: 14,
                }}
              >
                Ask about architecture, dependencies, or a file in this authorized workspace.
              </div>
            )}

            {messages.map((message) => {
              const isUser = message.role === 'user';
              const researchReport =
                message.metadata?.research_report && typeof message.metadata.research_report === 'object'
                  ? (message.metadata.research_report as GitHubResearchReport)
                  : null;
              const diagramData =
                message.metadata?.diagram && typeof message.metadata.diagram === 'object'
                  ? (message.metadata.diagram as Diagram)
                  : null;
              const evaluationReport =
                message.metadata?.evaluation_report && typeof message.metadata.evaluation_report === 'object'
                  ? (message.metadata.evaluation_report as EvaluationReport)
                  : null;

              if (isUser) {
                return (
                  <div
                    key={message.id}
                    data-testid="message-user"
                    style={{
                      alignSelf: 'flex-end',
                      maxWidth: '78%',
                      padding: '10px 14px',
                      borderRadius: '12px 12px 3px 12px',
                      background: 'var(--bg-user-message)',
                      color: '#302663',
                      fontSize: 14,
                      lineHeight: 1.5,
                      whiteSpace: 'pre-wrap',
                    }}
                  >
                    {message.content}
                  </div>
                );
              }

              return (
                <div
                  key={message.id}
                  data-testid="message-assistant"
                  style={{ display: 'flex', alignItems: 'flex-start', gap: 10, maxWidth: '100%' }}
                >
                  <ChronixMark />
                  <article
                    style={{
                      minWidth: 0,
                      flex: researchReport || diagramData || evaluationReport ? 1 : undefined,
                      maxWidth: researchReport || diagramData || evaluationReport ? '100%' : 690,
                      padding: '17px 18px',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: '4px 13px 13px 13px',
                      background: 'var(--bg-header)',
                      boxShadow: '0 1px 2px rgba(36, 31, 44, 0.025)',
                    }}
                  >
                    <AssistantText
                      content={message.content}
                      citations={collectCitations([message], null)}
                      onOpenSource={setInlineSource}
                    />
                    {diagramData && <div style={{ marginTop: 14 }}><DiagramViewer diagram={diagramData} /></div>}
                    {evaluationReport && <div style={{ marginTop: 14 }}><EvaluationReportView report={evaluationReport} /></div>}
                    {researchReport && (
                      <div style={{ marginTop: 14 }}>
                        <ResearchReportView
                          report={researchReport}
                          {...(onRerankResearch ? { onRerank: onRerankResearch } : {})}
                        />
                      </div>
                    )}
                  </article>
                </div>
              );
            })}

            {isRunning && (
              <div
                data-testid="streaming-indicator"
                style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-muted)', fontSize: 13 }}
              >
                <Badge variant="info">Running</Badge>
                <span>Chronix is working through the execution plan…</span>
              </div>
            )}

            {streamingText && (
              <div data-testid="streaming-message" style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                <ChronixMark />
                <article
                  style={{
                    maxWidth: 690,
                    padding: '17px 18px',
                    border: '1px solid #dcd4ff',
                    borderRadius: '4px 13px 13px 13px',
                    background: 'var(--bg-header)',
                  }}
                >
                  <AssistantText content={streamingText} />
                </article>
              </div>
            )}

            {narrow && <div className="chronix-mobile-insights">{insights}</div>}
          </div>
        </div>

        <MessageComposer
          workspace={workspace}
          running={isRunning}
          error={error}
          value={draft}
          onValueChange={onDraftChange}
          focusRequest={composerFocusRequest}
          onSend={onSend}
          onStop={onStop}
        />
      </section>
      {!narrow && <aside className="chronix-insights" aria-label="Execution plan and sources">{insights}</aside>}
      <SourceViewer citation={inlineSource} workspace={workspace} onClose={() => setInlineSource(null)} />
    </div>
  );
}
