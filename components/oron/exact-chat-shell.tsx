"use client";

import { ChevronDown, CirclePlus, Ellipsis, Search, type LucideIcon } from "lucide-react";
import { type ReactNode } from "react";
import { OronAvatar } from "@/components/oron/marks";

export type ExactNavigationItem = {
  id: string;
  label: string;
  short?: string;
  icon: LucideIcon;
  badge?: number;
};

export type ExactConversation = {
  id: string;
  title: string;
  preview?: string;
};

type ExactSidebarProps = {
  items: ExactNavigationItem[];
  activePage: string;
  onNavigate: (id: string) => void;
  userName: string;
  modelReady: boolean;
  onNewChat: () => void;
  conversations: ExactConversation[];
  activeConversationId: string | null;
  onSelectConversation: (id: string) => void;
  onSearchConversations: () => void;
};

/**
 * The desktop conversation rail. The parent owns all conversation loading,
 * routing, and mutations; this component only presents that live data.
 */
export function ExactSidebar({
  items,
  activePage,
  onNavigate,
  userName,
  modelReady,
  onNewChat,
  conversations,
  activeConversationId,
  onSelectConversation,
  onSearchConversations,
}: ExactSidebarProps) {

  return (
    <aside className="exact-sidebar" aria-label="Oron navigation">
      <div className="exact-sidebar__workspace">
        <div className="exact-sidebar__workspace-brand">
          <OronAvatar />
          <span>Oron</span>
          <ChevronDown aria-hidden="true" size={15} />
        </div>
      </div>

      <nav className="exact-sidebar__primary" aria-label="Main navigation">
        <button className="exact-sidebar__row exact-sidebar__new" type="button" onClick={onNewChat}>
          <CirclePlus aria-hidden="true" size={18} />
          <span>New chat</span>
        </button>
        {items.map(({ id, label, short, icon: Icon, badge }) => (
          <button
            className="exact-sidebar__row"
            data-active={activePage === id || undefined}
            type="button"
            key={id}
            aria-current={activePage === id ? "page" : undefined}
            aria-label={badge ? `${label}, ${badge} awaiting review` : label}
            onClick={() => onNavigate(id)}
          >
            <Icon aria-hidden="true" size={18} />
            <span className="exact-sidebar__nav-label" data-short={short || label}>{label}</span>
            {badge ? <span className="exact-sidebar__badge" aria-label={`${badge} awaiting review`}>{badge}</span> : null}
          </button>
        ))}
      </nav>

      <section className="exact-sidebar__history" aria-label="Recent chats">
        <div className="exact-sidebar__history-label">
          <div className="exact-sidebar__history-title" >
            <ChevronDown aria-hidden="true" size={15} />
            <span>Chats</span>
          </div>
          <button className="exact-sidebar__search-button" type="button" aria-label="Search chats" onClick={onSearchConversations}>
            <Search aria-hidden="true" size={15} />
          </button>

        </div>
        <div className="exact-sidebar__conversations">
          {conversations.map((conversation) => (
            <button
              className="exact-sidebar__conversation"
              data-active={activeConversationId === conversation.id || undefined}
              type="button"
              key={conversation.id}
              title={conversation.title}
              aria-current={activeConversationId === conversation.id ? "page" : undefined}
              onClick={() => onSelectConversation(conversation.id)}
            >
              <span>{conversation.title}</span>
              {conversation.preview ? <small>{conversation.preview}</small> : null}
            </button>
          ))}
        </div>
      </section>

      <div className="exact-sidebar__footer">
        <div className="exact-sidebar__presence">
          <span className="exact-sidebar__presence-dot" aria-hidden="true" />
          <span>{modelReady ? "Model configured" : "Model needs setup"}</span>
        </div>
        <div className="exact-sidebar__account">
          <span aria-hidden="true">{userName.slice(0, 1).toUpperCase()}</span>
          <strong>{userName}</strong>
          <Ellipsis aria-hidden="true" size={16} />
        </div>
      </div>
    </aside>
  );
}

type ExactChatHeaderProps = {
  title: string;
  subtitle?: string;
  onNewChat?: () => void;
  actions?: ReactNode;
};

/** Optional header slots for the live chat view; actions remain parent-owned. */
export function ExactChatHeader({ title, subtitle, onNewChat, actions }: ExactChatHeaderProps) {
  return (
    <header className="exact-chat-header">
      <div className="exact-chat-header__identity">
        <OronAvatar />
        <div>
          <h1>{title}</h1>
          {subtitle ? <p>{subtitle}</p> : null}
        </div>
      </div>
      <div className="exact-chat-header__actions">
        {onNewChat ? <button type="button" onClick={onNewChat}><CirclePlus aria-hidden="true" size={16} /><span>New chat</span></button> : null}
        {actions}
      </div>
    </header>
  );
}

export function ExactChatPanel({ children }: { children: ReactNode }) {
  return <section className="exact-chat-panel">{children}</section>;
}
