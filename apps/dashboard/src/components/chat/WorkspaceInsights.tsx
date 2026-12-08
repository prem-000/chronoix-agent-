'use client';

import React, { useEffect } from 'react';
import { ExecutionPlan, type AgentObservabilityRecord } from '@/components/planning/ExecutionPlan';
import { SourcesPanel } from '@/components/sources/SourcesPanel';
import type { ChatPanelFocus } from '@/components/layout/Sidebar';
import type { ConversationMessage, Plan, WorkspaceRecord } from '@/types/contracts';

export interface WorkspaceInsightsProps {
  workspace: WorkspaceRecord | null;
  messages: ConversationMessage[];
  plan: Plan | null;
  agentRecords: AgentObservabilityRecord[];
  mobile?: boolean;
  focus?: ChatPanelFocus;
  focusRequest?: number;
}

function EmptyPlan() {
  return (
    <section aria-labelledby="execution-plan-title">
      <h2 id="execution-plan-title" style={{ margin: 0, fontSize: 15, fontWeight: 680, letterSpacing: '-0.015em' }}>
        Execution plan
      </h2>
      <p style={{ margin: '10px 0 0', color: 'var(--text-muted)', fontSize: 12, lineHeight: 1.5 }}>
        Steps from the active run will appear here.
      </p>
    </section>
  );
}

export function WorkspaceInsights({
  workspace,
  messages,
  plan,
  agentRecords,
  mobile = false,
  focus = 'plan',
  focusRequest = 0,
}: WorkspaceInsightsProps) {
  useEffect(() => {
    if (focusRequest === 0) return;
    document.getElementById(`chronix-${mobile ? 'mobile' : 'desktop'}-${focus}`)
      ?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }, [focus, focusRequest, mobile]);

  const planContent = plan
    ? <ExecutionPlan plan={plan} agentRecords={agentRecords} hideHeading={mobile} />
    : mobile
      ? <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 12 }}>Steps from the active run will appear here.</p>
      : <EmptyPlan />;

  if (mobile) {
    return (
      <div aria-label="Conversation details" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <details id="chronix-mobile-plan" open={focus === 'plan'}>
          <summary style={{ cursor: 'pointer', fontSize: 14, fontWeight: 650 }}>Execution plan</summary>
          <div style={{ paddingTop: 12 }}>{planContent}</div>
        </details>
        <details id="chronix-mobile-sources" open={focus === 'sources'} style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 12 }}>
          <summary style={{ cursor: 'pointer', fontSize: 14, fontWeight: 650 }}>Sources</summary>
          <div style={{ paddingTop: 12 }}>
            <SourcesPanel workspace={workspace} messages={messages} plan={plan} hideHeading />
          </div>
        </details>
      </div>
    );
  }

  return (
    <div className="chronix-insights-scroll">
      <div id="chronix-desktop-plan">{planContent}</div>
      <div style={{ margin: '22px 0', borderTop: '1px solid var(--border-subtle)' }} />
      <div id="chronix-desktop-sources">
        <SourcesPanel workspace={workspace} messages={messages} plan={plan} />
      </div>
    </div>
  );
}
