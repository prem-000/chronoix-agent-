'use client';

import React, { useState } from 'react';
import { Tooltip } from '@/components/ui';
import type { Conversation } from '@/types/contracts';

export type NavDestination =
  | 'home'
  | 'code'
  | 'sources'
  | 'agents'
  | 'conversations'
  | 'search'
  | 'settings'
  // Legacy aliases are kept so older embedders can upgrade without a breaking type error.
  | 'chat'
  | 'workspace';
export type ChatPanelFocus = 'plan' | 'sources';

export interface SidebarProps {
  activeNav: NavDestination;
  panelOpen?: boolean;
  onSelectNav: (nav: NavDestination) => void;
  onClosePanel?: () => void;
  conversations: Conversation[];
  activeConversationId: string | null;
  onSelectConversation: (id: string) => void;
  onNewConversation: () => void;
  onOpenChatPanel?: (panel: ChatPanelFocus) => void;
  onSelectSearchResult?: (result: string) => void;
  workspaceName?: string | null;
  workspacePath?: string | null;
  /** @deprecated The rail owns collapse state now. */
  collapsed?: boolean;
  /** @deprecated The rail owns collapse state now. */
  onToggleCollapse?: () => void;
  /** @deprecated Use panelOpen. */
  mobileOpen?: boolean;
  /** @deprecated Use onClosePanel. */
  onCloseMobile?: () => void;
}

type IconName = 'home' | 'code' | 'sources' | 'agents' | 'conversations' | 'search' | 'settings' | 'plus' | 'close' | 'folder' | 'file' | 'history' | 'link';

function Icon({ name, size = 24 }: { name: IconName; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };
  const paths: Record<IconName, React.ReactNode> = {
    home: <path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1Z" />,
    code: <><path d="m8 9-3 3 3 3" /><path d="m16 9 3 3-3 3" /><path d="m14 5-4 14" /></>,
    sources: <><path d="M7 3h10a2 2 0 0 1 2 2v12" /><path d="M5 7h10a2 2 0 0 1 2 2v12H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z" /><path d="M7 12h6M7 16h5" /></>,
    agents: <><rect x="4" y="6" width="16" height="13" rx="3" /><path d="M12 3v3M8 12h.01M16 12h.01M9 16h6" /></>,
    conversations: <path d="M20 11a7.5 7.5 0 0 1-8 7.5 8.7 8.7 0 0 1-3.4-.7L4 19l1.2-3.4A7.1 7.1 0 0 1 4 11a8 8 0 0 1 16 0Z" />,
    search: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4.5 4.5" /></>,
    settings: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.2 2.2-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-3.2v-.2a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1-2.2-2.2.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.6-1H5v-3.2h.2a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9l-.1-.1 2.2-2.2.1.1a1.7 1.7 0 0 0 1.9.3 1.7 1.7 0 0 0 1-1.6V3.4h3.2v.2a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1 2.2 2.2-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2V13h-.2a1.7 1.7 0 0 0-1.6 1Z" /></>,
    plus: <><path d="M12 5v14M5 12h14" /></>,
    close: <><path d="m6 6 12 12M18 6 6 18" /></>,
    folder: <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H10l2 2h7.5A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5Z" />,
    file: <><path d="M6 3h8l4 4v14H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" /><path d="M14 3v5h5M8 13h8M8 17h5" /></>,
    history: <><path d="M3.5 12a8.5 8.5 0 1 0 2.5-6" /><path d="M3.5 5v4h4" /><path d="M12 7v5l3.5 2" /></>,
    link: <><path d="M10 13a5 5 0 0 0 7.1.1l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1" /><path d="M14 11a5 5 0 0 0-7.1-.1l-2 2A5 5 0 0 0 12 20l1.1-1.1" /></>,
  };
  return <svg {...common}>{paths[name]}</svg>;
}

const railItems: Array<{ id: NavDestination; label: string; icon: IconName }> = [
  { id: 'home', label: 'Home', icon: 'home' },
  { id: 'code', label: 'Code', icon: 'code' },
  { id: 'sources', label: 'Sources', icon: 'sources' },
  { id: 'agents', label: 'Agents', icon: 'agents' },
  { id: 'conversations', label: 'Conversations', icon: 'conversations' },
  { id: 'search', label: 'Search', icon: 'search' },
];

function RailButton({ label, icon, active = false, onClick }: { label: string; icon: IconName; active?: boolean; onClick: () => void }) {
  return (
    <Tooltip content={label}>
      <button type="button" className={`chronix-rail-button chronix-focusable${active ? ' is-active' : ''}`} aria-label={label} aria-pressed={active} onClick={onClick}>
        <Icon name={icon} />
      </button>
    </Tooltip>
  );
}

function PanelHeader({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <div className="chronix-section-panel-header">
      <h2>{title}</h2>
      <button type="button" className="chronix-panel-close chronix-focusable" aria-label={`Close ${title} sidebar`} onClick={onClose}>
        <Icon name="close" size={18} />
      </button>
    </div>
  );
}

function PanelRow({ icon, children, selected = false, onClick, label }: { icon?: IconName; children: React.ReactNode; selected?: boolean; onClick?: () => void; label?: string }) {
  const shared = <>{icon && <Icon name={icon} size={17} />}<span>{children}</span></>;
  if (!onClick) return <div className="chronix-panel-row">{shared}</div>;
  return <button type="button" className={`chronix-panel-row chronix-focusable${selected ? ' is-selected' : ''}`} onClick={onClick} aria-label={label}>{shared}</button>;
}

export function Sidebar({
  activeNav,
  panelOpen: panelOpenProp,
  onSelectNav,
  onClosePanel: onClosePanelProp,
  conversations,
  activeConversationId,
  onSelectConversation,
  onNewConversation,
  onOpenChatPanel,
  onSelectSearchResult,
  workspaceName,
  workspacePath,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const [searchTerm, setSearchTerm] = useState('');
  const panelOpen = panelOpenProp ?? mobileOpen ?? false;
  const onClosePanel = onClosePanelProp ?? onCloseMobile ?? (() => undefined);
  const currentNav: Exclude<NavDestination, 'chat' | 'workspace'> = activeNav === 'chat'
    ? 'conversations'
    : activeNav === 'workspace'
      ? 'home'
      : activeNav;
  const openConversation = (id: string) => {
    onSelectConversation(id);
    onClosePanel();
  };
  const panelContent = (() => {
    switch (currentNav) {
      case 'home': return <><PanelHeader title="Home" onClose={onClosePanel} /><div className="chronix-panel-scroll"><p className="chronix-panel-intro">Your workspace at a glance.</p><p className="chronix-panel-label">Workspace overview</p><PanelRow icon="folder" selected>{workspaceName ?? 'No workspace connected'}</PanelRow><PanelRow icon="history">Recent activity</PanelRow><PanelRow icon="history">Indexing status</PanelRow></div></>;
      case 'code': return <><PanelHeader title="Code" onClose={onClosePanel} /><div className="chronix-panel-scroll"><p className="chronix-panel-intro">Read-only file tree</p><PanelRow icon="folder" selected>{workspaceName ?? 'Workspace'}</PanelRow><PanelRow icon="folder">src</PanelRow><PanelRow icon="folder">apps</PanelRow><PanelRow icon="file">package.json</PanelRow><p className="chronix-panel-footnote">Select a folder or file in the code workspace.</p></div></>;
      case 'sources': return <><PanelHeader title="Sources" onClose={onClosePanel} /><div className="chronix-panel-scroll"><p className="chronix-panel-intro">Repositories, links, and cited files.</p><p className="chronix-panel-label">Cited files</p><PanelRow icon="file" onClick={() => onOpenChatPanel?.('sources')}>Open cited sources</PanelRow><p className="chronix-panel-label">Connected</p><PanelRow icon="folder">{workspaceName ?? 'Local workspace'}</PanelRow><PanelRow icon="link">Repository links</PanelRow></div></>;
      case 'agents': return <><PanelHeader title="Agents" onClose={onClosePanel} /><div className="chronix-panel-scroll"><p className="chronix-panel-intro">Agents and their recent runs.</p><p className="chronix-panel-label">Workspace agents</p><PanelRow icon="agents" onClick={() => onOpenChatPanel?.('plan')}>Execution plan</PanelRow><PanelRow icon="history">Run history</PanelRow></div></>;
      case 'conversations': return <><PanelHeader title="Conversations" onClose={onClosePanel} /><div className="chronix-panel-scroll"><button type="button" className="chronix-new-chat chronix-focusable" onClick={onNewConversation}><Icon name="plus" size={18} /> New conversation</button><p className="chronix-panel-label">Chat history</p>{conversations.length === 0 ? <p className="chronix-panel-footnote">No conversations yet.</p> : conversations.map((conversation) => <PanelRow key={conversation.id} icon="conversations" selected={conversation.id === activeConversationId} onClick={() => openConversation(conversation.id)} label={`Open conversation ${conversation.title}`}>{conversation.title}</PanelRow>)}</div></>;
      case 'search': {
        const suggestions = searchTerm.trim() ? [`Files matching “${searchTerm.trim()}”`, `Conversations mentioning “${searchTerm.trim()}”`] : ['Search files', 'Search conversations'];
        return <><PanelHeader title="Search" onClose={onClosePanel} /><div className="chronix-panel-scroll"><label className="chronix-search-field"><Icon name="search" size={17} /><span className="sr-only">Search workspace</span><input value={searchTerm} onChange={(event) => setSearchTerm(event.target.value)} placeholder="Search workspace" autoFocus /></label><p className="chronix-panel-label">Grouped results</p>{suggestions.map((result, index) => <PanelRow key={result} icon={index === 0 ? 'file' : 'conversations'} onClick={() => onSelectSearchResult?.(result)}>{result}</PanelRow>)}</div></>;
      }
      case 'settings': return <><PanelHeader title="Settings" onClose={onClosePanel} /><div className="chronix-panel-scroll"><p className="chronix-panel-intro">Configure this workspace and its connections.</p><PanelRow icon="settings" selected>Workspace</PanelRow><PanelRow icon="settings">Appearance</PanelRow><PanelRow icon="link">Providers</PanelRow>{workspacePath && <p className="chronix-panel-footnote">{workspacePath}</p>}</div></>;
    }
  })();

  return <>
    <aside className="chronix-icon-rail" aria-label="Primary navigation">
      <div className="chronix-rail-brand" aria-label="Chronix">C</div>
      <nav className="chronix-rail-nav" aria-label="Sections">
        {railItems.map((item) => <RailButton key={item.id} label={item.label} icon={item.icon} active={currentNav === item.id} onClick={() => onSelectNav(item.id)} />)}
        <RailButton label="New conversation" icon="plus" onClick={onNewConversation} />
      </nav>
      <div className="chronix-rail-bottom"><RailButton label="Settings" icon="settings" active={currentNav === 'settings'} onClick={() => onSelectNav('settings')} /></div>
    </aside>
    {panelOpen && <button type="button" className="chronix-section-backdrop" aria-label="Close section sidebar" onClick={onClosePanel} />}
    <aside className={`chronix-section-sidebar-slot${panelOpen ? ' is-open' : ''}`} aria-label={`${currentNav} sidebar`} aria-hidden={!panelOpen}><div className="chronix-section-sidebar">{panelContent}</div></aside>
  </>;
}
